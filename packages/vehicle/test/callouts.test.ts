import { describe, expect, it } from 'vitest';
import { Callouts, lowAirspeed, sanitizeCalloutSettings, type CalloutSample, type Say } from '../src/index.ts';

const FBWA = 5;
const PARAMS: Record<string, number> = { AIRSPEED_MIN: 10, AIRSPEED_STALL: 0 };

class Sim {
  t = 0;
  c = new Callouts();
  said: [number, Say][] = [];
  constructor(settings: object = {}, public params = PARAMS) {
    this.c.configure(settings);
  }
  private add = (s: Say[]) => s.forEach((x) => this.said.push([this.t / 1000, x]));
  fly(seconds: number, o: Partial<CalloutSample> = {}): this {
    for (let i = 0; i < seconds * 4; i++, this.t += 250) {
      this.add(this.c.sample({
        t: this.t, firmware: 'plane', mode: FBWA, modeName: 'FLY_BY_WIRE_A', armed: true, airspeed: 14.2, groundspeed: 15,
        altitude: 80, climb: 0, throttle: 50, voltage: 12.1, remaining: 70, ...o,
      }, (n) => this.params[n]));
      this.add(this.c.tick(this.t, false));
    }
    return this;
  }
  silence(seconds: number, lost = false): this {
    for (let i = 0; i < seconds * 2; i++, this.t += 500) this.add(this.c.tick(this.t, lost));
    return this;
  }
  /** Kinds spoken since the last call. */
  take(): string[] {
    return this.said.splice(0).map(([, s]) => s.kind);
  }
}

describe('airspeed callouts', () => {
  it('speaks at the interval in a chosen mode, and stops on a mode change or disarming', () => {
    const f = new Sim().fly(12);
    expect(f.said.map(([t]) => t)).toEqual([0, 4, 8]);
    expect(f.said[0][1]).toEqual({ kind: 'values', values: [['airspeed', 14.2]] });
    f.take();
    expect(f.fly(10, { mode: 10 }).take()).toEqual([]);
    expect(f.fly(1).take()).toEqual(['values']); // back in the mode: at once
    expect(f.fly(10, { armed: false }).take()).toEqual([]);
  });

  it('is silent for copters by default, when off, and while standing on the ground', () => {
    expect(new Sim().fly(10, { firmware: 'copter' }).said).toEqual([]);
    expect(new Sim({ enabled: false }).fly(10).said).toEqual([]);
    expect(new Sim().fly(10, { groundspeed: 0, altitude: 0, airspeed: 1 }).said).toEqual([]);
    expect(new Sim({ armedOnly: false }).fly(1, { armed: false }).take()).toEqual(['values']);
  });

  it('converts units and adds other values in a fixed order', () => {
    const f = new Sim({ unit: 'kmh', values: ['remaining', 'altitude', 'airspeed'] }).fly(1, { airspeed: 10, remaining: undefined });
    expect(f.said[0][1]).toEqual({ kind: 'values', values: [['airspeed', 36], ['altitude', 80]] });
  });

  it('also speaks when the airspeed changes', () => {
    const f = new Sim({ interval: 30, change: 2 }).fly(5);
    expect(f.take()).toEqual(['values']);
    expect(f.fly(5, { airspeed: 15 }).take()).toEqual([]);
    expect(f.fly(5, { airspeed: 17 }).take()).toEqual(['values']);
  });
});

describe('low airspeed warning', () => {
  it('comes at once, repeats faster, and ends with hysteresis', () => {
    const f = new Sim().fly(5);
    f.take();
    f.fly(6, { airspeed: 10.8 }); // below AIRSPEED_MIN 10 + margin 1
    expect(f.said.map(([t]) => t)).toEqual([5, 6.5, 8, 9.5]);
    expect(f.said[0][1]).toEqual({ kind: 'lowSpeed', speed: 10.8 });
    f.take();
    expect(f.fly(3, { airspeed: 11.2 }).take()).toEqual(['lowSpeed', 'lowSpeed']); // not yet clear of it
    f.fly(8, { airspeed: 14 });
    expect(new Set(f.take())).toEqual(new Set(['values']));
  });

  it('waits until the plane has flown: slow on the takeoff roll and after landing is normal', () => {
    const f = new Sim().fly(3, { airspeed: 0, groundspeed: 0, altitude: 0 }).fly(3, { airspeed: 6, groundspeed: 6, altitude: 0 });
    expect(f.take()).toEqual(['values']);
    expect(f.fly(2).fly(2, { airspeed: 9 }).take()).toContain('lowSpeed');
    expect(f.fly(10, { airspeed: 1, groundspeed: 0.5, altitude: 0 }).take()).toEqual([]);
  });

  it('takes the limit from whichever parameter the vehicle has', () => {
    const low = sanitizeCalloutSettings().low;
    const from = (p: Record<string, number>, o = {}) => lowAirspeed({ ...low, ...o }, (n) => p[n]);
    expect(from({ AIRSPEED_MIN: 10 })).toBe(11);
    expect(from({ ARSPD_FBW_MIN: 9 })).toBe(10);
    expect(from({ AIRSPEED_STALL: 8 }, { source: 'stall', margin: 2 })).toBe(10);
    expect(from({ AIRSPEED_STALL: 0 }, { source: 'stall' })).toBeUndefined();
    expect(from({}, { source: 'manual', speed: 12 })).toBe(12);
    expect(new Sim({}, {}).fly(5).fly(5, { airspeed: 3 }).take()).not.toContain('lowSpeed');
  });
});

describe('announcements', () => {
  it('telemetry lost: said once, no numbers until fresh data arrives', () => {
    const f = new Sim().fly(1);
    f.take();
    expect(f.silence(30).take()).toEqual(['linkLost']);
    expect(f.fly(1).take()).toEqual(['linkRestored', 'values']);
    // In a mode without callouts only on request
    expect(new Sim().fly(1, { mode: 10 }).silence(10, true).take()).toEqual([]);
    expect(new Sim({ announce: { link: true } }).fly(1, { mode: 10 }).silence(10, true).take()).toEqual(['linkLost']);
  });

  it('fresh airspeed ends the loss even if the link is marked lost until the next heartbeat', () => {
    const f = new Sim().fly(1).silence(10, true);
    f.take();
    f.fly(0.25).silence(1, true).fly(1);
    expect(f.take()).toEqual(['linkRestored', 'values']);
  });

  it('a dropped connection is lost telemetry, a chosen disconnect is not', () => {
    const f = new Sim().fly(1);
    expect(f.c.disconnected(true)).toEqual([{ kind: 'linkLost' }]);
    f.take();
    expect(f.fly(1).take()).toEqual(['linkRestored', 'values']);
    expect(f.c.disconnected(false)).toEqual([]);
    expect(f.fly(1).take()).toEqual(['values']);
  });

  it('mode, arming and vehicle warnings are optional', () => {
    const f = new Sim({ values: [], announce: { mode: true, arm: true, status: true } });
    f.fly(1, { armed: false }).fly(1).fly(1, { mode: 11, modeName: 'RTL' }).fly(1, { mode: 11, armed: false });
    expect(f.said.map(([, s]) => s)).toEqual([{ kind: 'armed' }, { kind: 'mode', name: 'RTL' }, { kind: 'disarmed' }]);
    f.fly(1);
    expect(f.c.status(0, 4, 'Bad GPS')).toEqual([{ kind: 'status', text: 'Bad GPS' }]);
    expect(f.c.status(1000, 4, 'Bad GPS')).toEqual([]); // repeated
    expect(f.c.status(1000, 6, 'info')).toEqual([]);
    expect(new Sim().c.status(0, 2, 'x')).toEqual([]);
  });
});

it('settings survive bad stored data', () => {
  const def = sanitizeCalloutSettings();
  for (const bad of [null, 3, [], { modes: 4, values: 'x', unit: 'toString', interval: 'a', low: null }]) expect(sanitizeCalloutSettings(bad)).toEqual(def);
  const s = sanitizeCalloutSettings({ modes: { plane: [], copter: [5, 'x'] }, values: [], interval: 0, unit: 'kt' });
  expect(s).toMatchObject({ modes: { plane: [], copter: [5] }, values: [], interval: 1, unit: 'kt' });
});
