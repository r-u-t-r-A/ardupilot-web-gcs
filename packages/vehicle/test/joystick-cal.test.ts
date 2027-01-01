import { expect, it } from 'vitest';
import { calibratedAxis, JoystickCalibrator, sanitizeAxisCalibration, sanitizeJoystickMapping, type AxisCalibration } from '../src/index.ts';

const DT = 20;
/** Runs the procedure; `rest1`/`rest2`: where the axes lie after letting go, `ends`: [low, high]. */
function run(rest1: number[], ends: [number, number][], rest2: number[], before: (AxisCalibration | null)[] = []) {
  const c = new JoystickCalibrator(before);
  let t = 0;
  const hold = (axes: number[], ms: number) => {
    for (const end = t + ms; t < end; t += DT) c.add(t, axes);
  };
  hold(rest1, 100);
  c.next();
  hold(rest1, 1200);
  expect(c.step).toBe('range');
  for (const k of [0, 1, 0, 1]) hold(ends.map((e) => e[k]), 100);
  c.next();
  hold(rest2, 100);
  c.next();
  hold(rest2, 1200);
  expect(c.step).toBe('done');
  return c.result!;
}

it('a drifting stick rests at 0 and still reaches both ends', () => {
  const r = run([0.088, -0.158], [[-0.9, 0.95], [-1, 0.8]], [0.06, -0.12]);
  expect([r.unmoved, r.free]).toEqual([[], []]);
  const [x, y] = r.axes;
  for (const v of [0.088, 0.06, 0.07]) expect(calibratedAxis(v, x)).toBe(0);
  for (const v of [-0.158, -0.12]) expect(calibratedAxis(v, y)).toBe(0);
  expect([-0.9, 0.95].map((v) => calibratedAxis(v, x))).toEqual([-1, 1]);
  expect([-1, 0.8].map((v) => calibratedAxis(v, y))).toEqual([-1, 1]);
  // rising all the way, without a jump
  let last = -1;
  for (let v = -1; v <= 1; v += 0.01) {
    const c = calibratedAxis(v, x);
    expect(c).toBeGreaterThanOrEqual(last);
    expect(c - last).toBeLessThan(0.03);
    last = c;
  }
});

it('a throttle without a spring, and a trigger, get the middle of their travel', () => {
  const r = run([-1, -1, 0], [[-1, 1], [-1, 1], [-1, 1]], [0.4, -1, 0]);
  expect(r.free).toEqual([0, 1]);
  expect(calibratedAxis(0, r.axes[0])).toBeCloseTo(0);
  expect(calibratedAxis(-1, r.axes[1])).toBe(-1);
  expect(calibratedAxis(1, r.axes[1])).toBe(1);
});

it('an axis that was not moved stays as it was', () => {
  const old = { min: -0.9, centre: 0.1, max: 0.9, rest: 0.03 };
  const r = run([0, 0.1, 0], [[-1, 1], [0.1, 0.4], [0, 0]], [0, 0.1, 0], [null, old]);
  expect(r.unmoved).toEqual([1, 2]);
  expect(r.axes.slice(1)).toEqual([old, null]);
});

it('waits while a stick is held, and needs a word from the user for each step', () => {
  const c = new JoystickCalibrator([]);
  let t = 0;
  for (; t < 3000; t += DT) c.add(t, [0]);
  expect(c.step).toBe('rest');
  c.next();
  for (; t < 6000; t += DT) c.add(t, [Math.sin(t / 100) * 0.1]);
  expect([c.step, c.measuring, c.disturbed]).toEqual(['rest', true, true]);
  for (; t < 7200; t += DT) c.add(t, [0.01]);
  expect([c.step, c.disturbed]).toEqual(['range', false]);
});

it('centre only: keeps the ends; refuses what cannot be a stick at rest', () => {
  const old = { min: -0.9, centre: 0, max: 0.8, rest: 0.05 };
  const c = new JoystickCalibrator([old, null, null], true);
  c.next();
  for (let t = 0; t < 1200; t += DT) c.add(t, [0.1, -0.16, -1]);
  expect(c.result!.axes[0]).toEqual({ min: -0.9, centre: 0.1, max: 0.8, rest: 0.05 });
  expect(calibratedAxis(-0.16, c.result!.axes[1])).toBe(0);
  expect(calibratedAxis(-1, c.result!.axes[1])).toBe(-1);
  expect([c.result!.free, c.result!.axes[2]]).toEqual([[2], null]);
});

it('stored calibrations survive a round trip, bad ones are dropped', () => {
  const good = { min: -1, centre: 0.1, max: 1, rest: 0.03 };
  const m = sanitizeJoystickMapping({ calibration: [good, null, { ...good, centre: 1 }, { ...good, rest: 0.5 }, { ...good, max: NaN }, 'x'] });
  expect(m.calibration).toEqual([good, null, null, null, null, null]);
  expect(sanitizeJoystickMapping(JSON.parse(JSON.stringify(m)))).toEqual(m);
  expect(sanitizeJoystickMapping({}).calibration).toEqual([]); // saved before there was one
  expect(sanitizeAxisCalibration(undefined)).toBeNull();
  expect(calibratedAxis(0.37, null)).toBe(0.37);
});
