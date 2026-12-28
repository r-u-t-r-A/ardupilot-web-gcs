import { afterEach, describe, expect, it } from 'vitest';
import { PLANE_MODE } from '@gcs/mavlink';
import { SimVehicle } from '@gcs/mock-vehicle';
import {
  AlertEngine, DETECTORS, detectorStatus, GcsLink, monitorAlerts, sanitizeAlertSettings, type AlertContext, type Sample,
} from '../src/index.ts';

const ID = 'throttleAirspeed';
const CRUISE = PLANE_MODE.PLANE_MODE_CRUISE;
const FBWA = PLANE_MODE.PLANE_MODE_FLY_BY_WIRE_A;
const ctx = (o: Partial<AlertContext> = {}): AlertContext => ({
  firmware: 'plane', airspeedSensor: true, param: (n) => (n === 'THR_MAX' ? 100 : undefined), ...o,
});

/** Flies synthetic telemetry at 4 Hz with some noise. */
class Flight {
  t = 0;
  alt = 100;
  engine = new AlertEngine();
  /** [seconds, code] at which each new alert id appeared */
  raised: [number, string][] = [];
  cleared: number[] = [];
  private ids = new Set<number>();
  private up = false;
  constructor(public c: AlertContext = ctx(), public mode: number = CRUISE) {}

  fly(seconds: number, f: Partial<Sample> | ((s: number) => Partial<Sample>)): this {
    for (let i = 0; i < seconds * 4; i++) {
      const o = typeof f === 'function' ? f(i / 4) : f;
      const n = (a: number, p: number) => a * Math.sin(this.t / p);
      const climb = (o.climb ?? 0) + n(0.15, 700);
      this.alt += climb / 4;
      this.engine.push({
        t: this.t, mode: this.mode, armed: true, groundspeed: 20, roll: 0, voltage: 12, current: 10, ...o,
        airspeed: (o.airspeed ?? 18) + n(0.3, 900), throttle: Math.min(100, (o.throttle ?? 50) + n(2, 500)), climb, altRel: this.alt,
      }, this.c);
      const { active } = this.engine.snapshot();
      for (const a of active) {
        if (!this.ids.has(a.id)) {
          this.ids.add(a.id);
          this.raised.push([this.t / 1000, a.code]);
        }
      }
      if (this.up && !active.length) this.cleared.push(this.t / 1000);
      this.up = active.length > 0;
      this.t += 250;
    }
    return this;
  }
  get active() {
    return this.engine.snapshot().active;
  }
}

describe('throttle vs airspeed detector', () => {
  it('same airspeed, 50 -> 90 % throttle: warns after the hold time, clears on recovery', () => {
    const f = new Flight().fly(150, {}).fly(30, { throttle: 90 });
    expect(f.raised).toHaveLength(1);
    const [at, code] = f.raised[0];
    expect(code).toBe('throttleUp');
    expect(at - 150).toBeGreaterThanOrEqual(10); // hold
    expect(at - 150).toBeLessThan(20); // hold + the 10 s window filling
    expect(f.active[0]).toMatchObject({ level: 'warning', acked: false, reduced: false });
    expect(f.active[0].values.baseline).toBeCloseTo(50, -0.5);
    f.fly(30, {});
    expect(f.active).toEqual([]);
    expect(f.engine.snapshot().recent[0]).toMatchObject({ end: 'recovered', code: 'throttleUp' });
  });

  it('a lasting fault does not become the new normal', () => {
    const f = new Flight().fly(150, {}).fly(900, { throttle: 90 });
    expect(f.active).toHaveLength(1);
    expect(f.raised).toHaveLength(1);
  });

  it('same throttle, airspeed drops in level flight: warns', () => {
    const f = new Flight(ctx(), FBWA).fly(150, {}).fly(5, (s) => ({ airspeed: 18 - s })).fly(30, { airspeed: 13 });
    expect(f.raised.map((r) => r[1])).toEqual(['airspeedDown']);
  });

  it('full throttle and still slower: warns, although neither the airspeed nor the throttle is the same', () => {
    const f = new Flight().fly(150, { throttle: 38, airspeed: 19.6 }).fly(40, { throttle: 100, airspeed: 17.2 }); // as flown in SITL
    expect(f.raised.map((r) => r[1])).toEqual(['throttleUp']);
  });

  it('gusts do not hide a fault', () => {
    const gusty = (throttle: number) => (s: number) => ({ throttle, climb: 1.2 * Math.sin(s * 3), roll: 20 * Math.sin(s * 2.5) });
    const f = new Flight().fly(150, gusty(50));
    expect(f.raised).toEqual([]);
    expect(f.fly(40, gusty(90)).raised).toHaveLength(1);
  });

  it('speed changes ordered by a mission are normal', () => {
    const f = new Flight(ctx(), PLANE_MODE.PLANE_MODE_AUTO);
    for (const [v, thr] of [[20, 40], [27, 70], [20, 40], [15, 30], [22, 47]]) f.fly(100, { airspeed: v, throttle: thr });
    expect(f.raised).toEqual([]);
  });

  it('slow drift (battery sag) is normal', () => {
    expect(new Flight().fly(150, {}).fly(600, (s) => ({ throttle: 50 + s / 60 })).raised).toEqual([]);
  });

  it('climbs, descents and turns are excluded, and the history around them still counts', () => {
    const f = new Flight().fly(150, {}).fly(60, { climb: 3, throttle: 90 }).fly(60, {})
      .fly(60, { roll: 35, throttle: 85 }).fly(60, {}).fly(40, { climb: -3, throttle: 5 }).fly(60, {});
    expect(f.raised).toEqual([]);
    expect(f.fly(30, { throttle: 90 }).raised).toHaveLength(1);
  });

  it('a mode change starts over', () => {
    const f = new Flight().fly(150, {});
    f.mode = PLANE_MODE.PLANE_MODE_LOITER;
    expect(f.fly(120, { throttle: 90 }).raised).toEqual([]);
  });

  it('ends an alert on a mode change and on disarming, and keeps it in the history', () => {
    const f = new Flight().fly(150, {}).fly(30, { throttle: 90 });
    f.mode = PLANE_MODE.PLANE_MODE_RTL;
    f.fly(1, { throttle: 90 });
    expect(f.active).toEqual([]);
    expect(f.engine.snapshot().recent[0].end).toBe('reset');
    const g = new Flight().fly(150, {}).fly(30, { throttle: 90 }).fly(1, { armed: false });
    expect(g.active).toEqual([]);
  });

  it('does not monitor VTOL modes, takeoff or other firmware', () => {
    for (const m of [PLANE_MODE.PLANE_MODE_QLOITER, PLANE_MODE.PLANE_MODE_TAKEOFF, PLANE_MODE.PLANE_MODE_AUTOLAND]) {
      expect(new Flight(ctx(), m).fly(150, {}).fly(30, { throttle: 90 }).raised).toEqual([]);
    }
    expect(new Flight(ctx({ firmware: 'copter' }), 7).fly(150, {}).fly(30, { throttle: 90 }).raised).toEqual([]);
  });

  it('the pilot moving the throttle is not a fault', () => {
    // More throttle: the plane speeds up. Less: it slows down. Back again: it is slow at first.
    const to = (from: number, v: number) => (s: number) => v + (from - v) * Math.exp(-s / 8);
    const f = new Flight(ctx(), FBWA).fly(150, {})
      .fly(60, (s) => ({ throttle: 90, airspeed: to(18, 26)(s) }))
      .fly(60, (s) => ({ throttle: 35, airspeed: to(26, 14)(s) }))
      .fly(60, (s) => ({ throttle: 50, airspeed: to(14, 18)(s) }));
    expect(f.raised).toEqual([]);
  });

  it('full throttle and still sinking in a TECS mode is critical, and re-opens an acknowledged alert', () => {
    const f = new Flight().fly(150, {}).fly(30, { throttle: 90 });
    f.engine.ack(f.active[0].id);
    expect(f.active[0].acked).toBe(true);
    f.fly(30, { throttle: 100, climb: -2, airspeed: 16 });
    expect(f.active[0]).toMatchObject({ code: 'saturated', level: 'critical', acked: false });
    const g = new Flight().fly(150, {}).fly(15, { throttle: 100, climb: -2, airspeed: 16 });
    expect(g.raised.map((r) => r[1])).toEqual(['saturated']); // no extra hold time
    expect(new Flight(ctx({ param: () => undefined })).fly(150, {}).fly(60, { throttle: 100, climb: -2 }).raised).toEqual([]);
    // A manual-throttle descent at full throttle is the pilot's choice
    expect(new Flight(ctx(), FBWA).fly(150, {}).fly(60, { throttle: 100, climb: -2, airspeed: 25 }).raised).toEqual([]);
  });

  it('does not flap around the threshold, and a quick return stays acknowledged', () => {
    const f = new Flight().fly(150, {}).fly(30, { throttle: 80 });
    f.engine.ack(f.active[0].id);
    f.fly(120, (s) => ({ throttle: 75 + 4 * Math.sin(s / 6) }));
    expect(f.cleared).toEqual([]);
    f.fly(20, {}).fly(40, { throttle: 90 });
    expect(f.cleared).toHaveLength(1);
    expect(f.raised).toHaveLength(1); // same alert id
    expect(f.active[0].acked).toBe(true);
  });

  it('keeps an alert through a telemetry gap', () => {
    const f = new Flight().fly(150, {}).fly(30, { throttle: 90 });
    f.t += 60_000;
    f.fly(60, { throttle: 90 });
    expect(f.active).toHaveLength(1);
    expect(f.fly(30, {}).active).toEqual([]);
  });

  it('needs an airspeed sensor unless switched on', () => {
    const c = ctx({ airspeedSensor: false });
    expect(new Flight(c).fly(150, {}).fly(30, { throttle: 90 }).raised).toEqual([]);
    const f = new Flight(c);
    f.engine.configure({ [ID]: { enabled: 'on' } });
    expect(f.fly(150, {}).fly(30, { throttle: 90 }).active[0].reduced).toBe(true);
    const s = sanitizeAlertSettings({})[ID];
    expect(detectorStatus(DETECTORS[0], s, c)).toBe('noSensor');
    expect(detectorStatus(DETECTORS[0], { ...s, enabled: 'on' }, c)).toBe('reduced');
  });
});

describe('alert settings', () => {
  it('survive bad stored data', () => {
    const def = sanitizeAlertSettings(undefined);
    for (const bad of [null, 'x', [], { [ID]: 3 }, { [ID]: { enabled: 'maybe', values: { hold: 'a', window: NaN } } }]) {
      expect(sanitizeAlertSettings(bad)).toEqual(def);
    }
    const s = sanitizeAlertSettings({ [ID]: { enabled: 'off', severity: 'critical', voice: false, values: { hold: 1000, throttleRise: 30 } }, gone: {} });
    expect(Object.keys(s)).toEqual([ID]);
    expect(s[ID]).toMatchObject({ enabled: 'off', severity: 'critical', voice: false });
    expect(s[ID].values).toMatchObject({ hold: 60, throttleRise: 30, window: 10 });
  });
});

describe('monitoring a link', () => {
  let cleanup: (() => void)[] = [];
  afterEach(() => {
    cleanup.forEach((f) => f());
    cleanup = [];
  });
  it('raises and clears an alert on the simulated plane', async () => {
    let vehicle!: SimVehicle;
    const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)) });
    vehicle = new SimVehicle({ plane: true, send: (b) => queueMicrotask(() => link.receive(b)) });
    const engine = new AlertEngine();
    let changes = 0;
    let t = 0; // each VFR_HUD counts as 2 s, so the flight passes quickly
    engine.configure({ [ID]: { values: { window: 10, baseline: 20, hold: 2 } } });
    cleanup.push(monitorAlerts(link, engine, () => changes++, () => (t += 2000)), () => link.stop(), () => vehicle.stop());
    link.start();
    vehicle.start();
    const until = async (cond: () => boolean, ms: number) => {
      const t0 = Date.now();
      while (!cond()) {
        if (Date.now() - t0 > ms) throw new Error('condition not met in time');
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    await until(() => t > 30_000, 15_000);
    expect(engine.snapshot().active).toEqual([]);
    vehicle.setParam('SIM_ENGINE_MUL', 0.55);
    await until(() => engine.snapshot().active.length === 1, 15_000);
    expect(changes).toBeGreaterThan(0);
    expect(engine.snapshot().active[0]).toMatchObject({ code: 'throttleUp', reduced: false });
    vehicle.setParam('SIM_ENGINE_MUL', 1);
    await until(() => engine.snapshot().active.length === 0, 15_000);
  }, 50_000);
});
