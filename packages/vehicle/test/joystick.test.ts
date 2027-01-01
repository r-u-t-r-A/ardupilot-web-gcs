import { afterEach, describe, expect, it } from 'vitest';
import { SimVehicle } from '@gcs/mock-vehicle';
import {
  gamepadPreset, GcsLink, joystickIssues, JoystickMapper, JoystickSender, newAxis, newSwitch, missingInputs, overrideFields, sanitizeJoystickMapping, takeoverRisks, transmitterPreset,
  type ChannelSource, type JoystickAction, type JoystickInput,
} from '../src/index.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const input = (axes: number[] = [], ...on: number[]): JoystickInput => ({ axes, buttons: Array.from({ length: 12 }, (_, i) => on.includes(i)) });
const CAL: Record<string, number> = { RC1_MIN: 1000, RC1_TRIM: 1400, RC1_MAX: 2000, RC3_MIN: 1100, RC3_TRIM: 1100, RC3_MAX: 1900 };
const param = (n: string) => CAL[n];
function mapper(channels: (ChannelSource | null)[], actions: JoystickAction[] = []) {
  const m = new JoystickMapper();
  m.configure({ channels, actions });
  return m;
}

describe('channels', () => {
  it('scales an axis to the radio calibration, around its trim', () => {
    const m = mapper([newAxis(0), null, newAxis(0)]);
    const at = (v: number) => m.channels(input([v]), param);
    expect([-1, -0.5, 0, 0.5, 1].map((v) => at(v)[0])).toEqual([1000, 1200, 1400, 1700, 2000]);
    expect([-1, 0, 1].map((v) => at(v)[2])).toEqual([1100, 1500, 1900]); // throttle: linear, trim is its low end
    expect(at(0)[1]).toBe(0); // not used
    expect(at(0)).toHaveLength(16);
  });

  it('inverts, and applies deadband and expo without losing full travel', () => {
    const m = mapper([{ type: 'axis', axis: 0, invert: true, deadband: 10, expo: 50 }]);
    const at = (v: number) => m.channels(input([v]), () => undefined)[0];
    expect([-1, 0.1, -0.1, 1].map(at)).toEqual([2000, 1500, 1500, 1000]);
    expect(at(-0.55)).toBe(Math.round(1500 + 500 * (0.5 * 0.5 + 0.5 * 0.125)));
  });

  it('2- and 3-position switches', () => {
    const m = mapper([newSwitch(0), newSwitch(1, 2)]);
    const at = (...on: number[]) => m.channels(input([], ...on), param).slice(0, 2);
    expect(at()).toEqual([1000, 1500]);
    expect(at(0, 1)).toEqual([2000, 1000]);
    expect(at(2)).toEqual([1000, 2000]);
  });

  it('push buttons: momentary, and stepping on each press', () => {
    const m = mapper([
      { type: 'button', button: 0, mode: 'momentary', values: [1000, 2000] },
      { type: 'button', button: 1, mode: 'step', values: [1000, 1500, 2000] },
    ]);
    const at = (...on: number[]) => m.channels(input([], ...on), param).slice(0, 2);
    expect(at(1)).toEqual([1000, 1000]); // held at the start: not a press
    expect([at(), at(1), at(1), at(), at(1), at(), at(1)].map((x) => x[1])).toEqual([1000, 1500, 1500, 1500, 2000, 2000, 1000]);
    expect([at(0), at()].map((x) => x[0])).toEqual([2000, 1000]);
  });
});

describe('commands', () => {
  const FBWA = { type: 'mode', firmware: 'plane', mode: 5 } as const;
  const RTL = { type: 'mode', firmware: 'plane', mode: 11 } as const;
  const sw = (pos: number, ...buttons: number[]) => ({ type: 'switch', buttons, pos }) as const;

  it('nothing fires for positions that were on when control started', () => {
    const m = mapper([], [{ when: sw(1, 0), do: { type: 'arm' } }, { when: sw(0, 1), do: RTL }]);
    m.begin(input([], 0));
    for (let t = 0; t < 3000; t += 100) expect(m.commands(t, input([], 0), 'plane')).toEqual([]);
  });

  it('arming needs a one second hold; a switch back disarms', () => {
    const m = mapper([], [{ when: sw(1, 0), do: { type: 'arm' } }, { when: sw(0, 0), do: { type: 'disarm' } }]);
    m.begin(input());
    expect(m.commands(0, input([], 0), 'plane')).toEqual([]);
    expect(m.commands(900, input([], 0), 'plane')).toEqual([]);
    expect(m.commands(1000, input([], 0), 'plane')).toEqual([{ type: 'arm' }]);
    expect(m.commands(5000, input([], 0), 'plane')).toEqual([]); // once
    expect(m.commands(5100, input(), 'plane')).toEqual([]);
    expect(m.commands(5300, input(), 'plane')).toEqual([{ type: 'disarm' }]);
  });

  it('a 3-position switch passing its middle does not select the middle mode', () => {
    const m = mapper([], [{ when: sw(0, 0, 1), do: FBWA }, { when: sw(2, 0, 1), do: RTL }]);
    m.begin(input([], 0));
    expect(m.commands(0, input(), 'plane')).toEqual([]);
    expect(m.commands(100, input([], 1), 'plane')).toEqual([RTL]);
    m.commands(200, input(), 'plane');
    expect(m.commands(400, input(), 'plane')).toEqual([FBWA]);
  });

  it('works from an axis position, and ignores modes of another vehicle type', () => {
    const m = mapper([], [{ when: { type: 'axis', axis: 0, pos: 2 }, do: RTL }]);
    m.begin(input([-1]));
    m.commands(0, input([1]), 'plane');
    expect(m.commands(200, input([1]), 'plane')).toEqual([RTL]);
    m.commands(300, input([0]), 'copter');
    m.commands(400, input([1]), 'copter');
    expect(m.commands(700, input([1]), 'copter')).toEqual([]);
  });
});

it('presets follow the channel map and leave the rest to the receiver', () => {
  const g = gamepadPreset((n) => ({ RCMAP_THROTTLE: 1, RCMAP_ROLL: 3 })[n]);
  expect(g.channels.slice(0, 5)).toEqual([newAxis(1, true), newAxis(3), newAxis(2), newAxis(0), null]);
  const r = transmitterPreset(8, 24);
  expect(r.channels[7]).toEqual(newAxis(7));
  expect(r.channels[15]).toEqual(newSwitch(7));
  expect(transmitterPreset(4, 2).channels.filter(Boolean)).toHaveLength(6);
});

it('mappings survive bad stored data and round-trip', () => {
  const empty = sanitizeJoystickMapping();
  for (const bad of [null, 5, { channels: 3, actions: {} }, { channels: [{ type: 'axis', axis: 'x' }, { type: 'switch', buttons: [] }], actions: [null, { when: {}, do: {} }] }]) {
    expect(sanitizeJoystickMapping(bad)).toEqual(empty);
  }
  const m = { ...transmitterPreset(8, 8), actions: [{ when: { type: 'switch', buttons: [1, 2], pos: 0 }, do: { type: 'arm' } }] };
  expect(sanitizeJoystickMapping(JSON.parse(JSON.stringify(m)))).toEqual(m);
});

it('finds vehicle settings that prevent joystick control or a safe failure', () => {
  const ids = (p: Record<string, number>) => joystickIssues((n) => p[n]).map((i) => `${i.id}:${i.level}`);
  expect(ids({ SYSID_MYGCS: 255, RC_OPTIONS: 32, RC_OVERRIDE_TIME: 3, FS_THR_ENABLE: 1 })).toEqual([]);
  expect(ids({ SYSID_MYGCS: 250 })).toEqual(['gcsId:error']);
  expect(ids({ MAV_GCS_SYSID: 250, MAV_GCS_SYSID_HI: 255 })).toEqual([]);
  expect(ids({ RC_OPTIONS: 2, RC_OVERRIDE_TIME: 0 })).toEqual(['ignored:error', 'timeoutZero:error']);
  expect(ids({ RC_OVERRIDE_TIME: -1, THR_FAILSAFE: 2, RC7_OPTION: 46 })).toEqual(['timeoutNever:error', 'failsafeOff:warn', 'enableSwitch:info']);
});

it('as the only controller, the GCS failsafe matters too', () => {
  const p = (n: string) => ({ FS_GCS_ENABLE: 0, FS_THR_ENABLE: 1 })[n];
  expect(joystickIssues(p)).toEqual([]);
  expect(joystickIssues(p, 255, true).map((i) => [i.id, i.level])).toEqual([['gcsFailsafeOff', 'warn']]);
});

it('warns about what taking control would change on the vehicle', () => {
  const P: Record<string, number> = { FLTMODE_CH: 5, RC7_OPTION: 153, RC8_OPTION: 9, RC10_OPTION: 153, RC10_REVERSED: 1 };
  const all = [1500, 1500, 1000, 1500];
  const risks = (us: Record<number, number>, vehicle: Record<number, number>, armed = false) => {
    const list = (o: Record<number, number>) => Array.from({ length: 16 }, (_, i) => o[i + 1] ?? all[i] ?? 0);
    return takeoverRisks(list(us), list(vehicle), armed, (n) => P[n]).map((r) => `${r.kind}${r.channel}${r.block ? '!' : ''}`);
  };
  expect(risks({}, {}, true)).toEqual([]);
  expect(risks({ 3: 1300 }, {}, true)).toEqual(['throttle3']);
  expect(risks({ 3: 1300 }, {}, false)).toEqual([]);
  expect(risks({ 5: 1300 }, { 5: 1400 })).toEqual(['switch5']); // another flight mode
  expect(risks({ 8: 1000 }, { 8: 1100 })).toEqual([]);
  expect(risks({ 8: 1000 }, {})).toEqual(['switch8']); // unknown
  expect(risks({ 7: 1000 }, { 7: 2000 }, true)).toEqual(['arm7!']); // would disarm in flight
  expect(risks({ 7: 2000 }, { 7: 1000 })).toEqual(['arm7!']); // would arm
  expect(risks({ 7: 2000 }, { 7: 1950 }, true)).toEqual([]);
  expect(risks({ 7: 1000 }, {})).toEqual([]); // disarmed, low: harmless
  expect(risks({ 7: 1000 }, {}, true)).toEqual(['arm7!']);
  expect(risks({ 10: 1000 }, {})).toEqual(['arm10!']); // reversed: low may mean arm
  expect(takeoverRisks([0, 0, 0, 0, 0, 0, 1000], [], false, () => undefined).map((r) => r.kind)).toEqual(['sticks']);
});

it('finds mapped inputs the device lacks', () => {
  const m = { ...transmitterPreset(4, 2), actions: [{ when: { type: 'switch', buttons: [1, 5], pos: 0 }, do: { type: 'arm' } }] as JoystickAction[] };
  expect(missingInputs(m, { axes: [0, 0, 0], buttons: [false, false] })).toEqual([{ type: 'axis', index: 3 }, { type: 'button', index: 5 }]);
  expect(missingInputs(m, input([0, 0, 0, 0]))).toEqual([]);
});

it('encodes ignore and release differently for channels 1-8 and 9-18', () => {
  const f = overrideFields([1500], new Set([0, 1, 9]));
  expect([f.chan1_raw, f.chan2_raw, f.chan3_raw, f.chan9_raw, f.chan10_raw, f.chan18_raw]).toEqual([1500, 0, 65535, 0, 65534, 0]);
});

describe('sender, against the mock vehicle', () => {
  let cleanup: (() => void)[] = [];
  afterEach(() => cleanup.splice(0).forEach((f) => f()));

  async function setup() {
    let sim!: SimVehicle;
    const link = new GcsLink({ send: (b) => queueMicrotask(() => sim.receive(b)), autoLoadParams: false });
    sim = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)) });
    const lost: number[] = [];
    const joy = new JoystickSender(link, () => lost.push(Date.now()));
    cleanup.push(() => joy.stop(), () => link.stop(), () => sim.stop());
    link.start();
    sim.start();
    await sleep(50);
    const sent = () => sim.received.filter((n) => n === 'RC_CHANNELS_OVERRIDE').length;
    return { sim, link, joy, lost, sent };
  }
  const us = (o: Record<number, number>) => Array.from({ length: 16 }, (_, i) => o[i + 1] ?? 0);

  it('overrides only the mapped channels, and the vehicle reports them, also beyond channel 8', async () => {
    const { sim, link, joy } = await setup();
    joy.start(us({ 1: 1700, 10: 1900 }), 50);
    await sleep(250);
    expect([sim.override(1), sim.override(2), sim.override(10)]).toEqual([1700, undefined, 1900]);
    expect(link.vehicle!.rc.channels[0]).toBe(1700);
    expect(link.vehicle!.rc.channels[9]).toBe(1900);
    joy.update(us({ 10: 1100 })); // channel 1 removed from the mapping: handed back
    await sleep(60);
    expect([sim.override(1), sim.override(10)]).toEqual([undefined, 1100]);
  });

  it('release hands everything back and ends', async () => {
    const { sim, joy, sent } = await setup();
    joy.start(us({ 1: 1700, 10: 1900 }), 50);
    await sleep(50);
    joy.release();
    await sleep(10);
    expect([sim.override(1), sim.override(10)]).toEqual([undefined, undefined]);
    joy.update(us({ 1: 1700 })); // late data does not take control again
    await sleep(700);
    const n = sent();
    await sleep(300);
    expect(sent()).toBe(n);
    expect(sim.override(1)).toBeUndefined();
  });

  it('dead man: releases when the stick data stops', async () => {
    const { sim, joy, lost } = await setup();
    joy.start(us({ 3: 1600 }), 20);
    await sleep(300);
    expect([sim.override(3), lost.length]).toEqual([1600, 0]);
    await sleep(600);
    expect([sim.override(3), lost.length, joy.active]).toEqual([undefined, 1, false]);
  });

  it('dead man: data after a gap (the computer slept) does not hide it', async () => {
    const { sim, link } = await setup();
    let t = 1000;
    let lost = 0;
    const joy = new JoystickSender(link, () => lost++, () => t);
    cleanup.push(() => joy.stop());
    joy.start(us({ 3: 1600 }), 5);
    t += 600_000;
    joy.update(us({ 3: 1700 }));
    await sleep(20);
    expect([joy.active, lost, sim.override(3)]).toEqual([false, 1, undefined]);
  });

  it('release resolves after its last repeat, and stops arming but not disarming', async () => {
    const { sim, joy, sent } = await setup();
    joy.start(us({ 1: 1500 }), 5);
    sim['dropCommands'] = 1; // the arm goes unanswered
    const arm = joy.command({ type: 'arm' });
    arm.catch(() => undefined);
    await sleep(50);
    const n = sent();
    await joy.release();
    expect(sent() - n).toBe(5);
    await expect(arm).rejects.toThrow(/cancelled/);
    await expect(joy.command({ type: 'arm' })).rejects.toThrow(/ended/);
    await sleep(1600);
    expect(sim.armed).toBe(false);
  });

  it('sends less while the radio reports a full buffer', async () => {
    const { sim, joy, sent } = await setup();
    const run = async () => {
      const n = sent();
      for (let i = 0; i < 6; i++) {
        joy.update(us({ 1: 1500 }));
        await sleep(100);
      }
      return sent() - n;
    };
    joy.start(us({ 1: 1500 }), 50);
    const normal = await run();
    sim.send('RADIO_STATUS', { txbuf: 10 });
    const busy = await run();
    expect(busy).toBeGreaterThan(0);
    expect(busy).toBeLessThan(normal / 2);
  });

  it('measures the delay, and sends less when it shows that the radio queues', async () => {
    const wire = { ms: 0 };
    let sim!: SimVehicle;
    const link = new GcsLink({ send: (b) => void setTimeout(() => sim.receive(b), wire.ms), autoLoadParams: false });
    sim = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)) });
    const joy = new JoystickSender(link, () => undefined);
    cleanup.push(() => joy.stop(), () => link.stop(), () => sim.stop());
    link.start();
    sim.start();
    const count = async () => {
      const n = sim.received.filter((x) => x === 'RC_CHANNELS_OVERRIDE').length;
      for (let i = 0; i < 6; i++) {
        joy.update(us({ 1: 1500 }));
        await sleep(100);
      }
      return sim.received.filter((x) => x === 'RC_CHANNELS_OVERRIDE').length - n;
    };
    await sleep(1200);
    expect(link.snapshot().delayMs).toBeLessThan(100);
    joy.start(us({ 1: 1500 }), 50);
    const normal = await count();
    wire.ms = 60_000; // nothing arrives any more: the age of the request counts
    joy.release();
    await sleep(2300);
    expect(link.snapshot().delayMs).toBeGreaterThan(1000);
    wire.ms = 0;
    joy.start(us({ 1: 1500 }), 50);
    expect(await count()).toBeLessThan(normal / 2);
  });

  it('the vehicle ignores another GCS id, and drops overrides by itself after RC_OVERRIDE_TIME', async () => {
    const { sim, link } = await setup();
    sim.setParam('RC_OVERRIDE_TIME', 0.2);
    link.send('RC_CHANNELS_OVERRIDE', { ...link.target(), ...overrideFields([1600]) });
    await sleep(20);
    expect(sim.override(1)).toBe(1600);
    await sleep(250);
    expect(sim.override(1)).toBeUndefined();
    sim.setParam('SYSID_MYGCS', 254);
    link.send('RC_CHANNELS_OVERRIDE', { ...link.target(), ...overrideFields([1600]) });
    await sleep(20);
    expect(sim.override(1)).toBeUndefined();
  });
});
