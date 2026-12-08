import { describe, expect, it } from 'vitest';
import { motorFunction, motorLayout, motorOutputs, type LayoutMotor } from '../src/index.ts';

/** Clockwise angle from the nose, in degrees. */
const bearing = (m: LayoutMotor) => (Math.round((Math.atan2(m.x, m.y) * 180) / Math.PI) + 360) % 360;
const summary = (ms: LayoutMotor[]) => ms.map((m) => `${String.fromCharCode(64 + m.testOrder)}${m.number}${m.spin ?? '?'}@${bearing(m)}`);

describe('motor layouts', () => {
  it('quad X matches the wiki: 1 front right CCW, test order clockwise from there', () => {
    const l = motorLayout(1, 1)!;
    expect(l.className).toBe('QUAD');
    expect(l.typeName).toBe('X');
    expect(summary(l.motors)).toEqual(['A1ccw@45', 'B4cw@135', 'C2ccw@225', 'D3cw@315']);
    expect(Math.hypot(l.motors[0].x, l.motors[0].y)).toBeCloseTo(1);
  });

  it('quad plus and Betaflight X (1 rear right, 2 front right, 3 rear left, 4 front left)', () => {
    expect(summary(motorLayout(1, 0)!.motors)).toEqual(['A3cw@0', 'B1ccw@90', 'C4cw@180', 'D2ccw@270']);
    expect(summary(motorLayout(1, 12)!.motors)).toEqual(['A2ccw@45', 'B1cw@135', 'C3ccw@225', 'D4cw@315']);
  });

  it('hexa X: six motors clockwise from front right', () => {
    const ms = motorLayout(2, 1)!.motors;
    expect(ms.map((m) => m.number)).toEqual([5, 1, 4, 6, 2, 3]);
    expect(ms.map(bearing)).toEqual([30, 90, 150, 210, 270, 330]);
  });

  it('marks coaxial motors (Y6, octaquad)', () => {
    const y6 = motorLayout(5, 10)!;
    expect(y6.motors).toHaveLength(6);
    expect(y6.motors.every((m) => m.stacked === 2)).toBe(true);
    expect(motorLayout(4, 1)!.motors.every((m) => m.stacked === 2)).toBe(true);
    expect(motorLayout(1, 1)!.motors.every((m) => m.stacked === 1)).toBe(true);
  });

  it('tricopter: test step C is the tail servo, drawn on the tail arm', () => {
    const ms = motorLayout(7, 0)!.motors;
    expect(ms.map((m) => [m.number, !!m.servo])).toEqual([[1, false], [4, false], [7, true], [2, false]]);
    expect(ms[2]).toMatchObject({ x: 0, stacked: 1 });
    expect(ms[2].y).toBeLessThan(0);
    expect(ms[2].y).toBeGreaterThan(ms[1].y);
    // pitch-reversed: the single motor is at the front
    expect(motorLayout(7, 6)!.motors.find((m) => m.servo)!.y).toBeGreaterThan(0);
  });

  it('has no layout for helicopters, single/coax or unknown types', () => {
    expect(motorLayout(6, 0)).toBeUndefined();
    expect(motorLayout(8, 0)).toBeUndefined();
    expect(motorLayout(1, 99)).toBeUndefined();
  });

  it('every layout has test orders 1..n', () => {
    for (let c = 0; c < 20; c++) {
      for (let t = 0; t < 20; t++) {
        const l = motorLayout(c, t);
        if (l) expect(l.motors.map((m) => m.testOrder)).toEqual(l.motors.map((_, i) => i + 1));
      }
    }
  });
});

describe('motor outputs', () => {
  it('uses ArduPilot motor function numbers', () => {
    expect([1, 8, 9, 12, 13, 32].map(motorFunction)).toEqual([33, 40, 82, 85, 160, 179]);
  });

  it('finds the output each motor is assigned to', () => {
    const p: Record<string, number> = { SERVO1_FUNCTION: 34, SERVO2_FUNCTION: 33, SERVO3_FUNCTION: 0, SERVO9_FUNCTION: 36, SERVO10_FUNCTION: 82 };
    const out = motorOutputs((n) => p[n], [1, 2, 3, 4, 9]);
    expect([...out].sort((a, b) => a[0] - b[0])).toEqual([[1, 2], [2, 1], [4, 9], [9, 10]]);
  });
});
