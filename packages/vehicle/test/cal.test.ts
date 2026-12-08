import { afterEach, describe, expect, it } from 'vitest';
import { MAG_CAL_STATUS, MAV_RESULT } from '@gcs/mavlink';
import { SimVehicle, type SimVehicleOptions } from '@gcs/mock-vehicle';
import { GcsLink, type CalState } from '../src/index.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 8000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('condition not met in time');
    await sleep(10);
  }
};

let cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.forEach((f) => f());
  cleanup = [];
});

function setup(simOpts: Partial<SimVehicleOptions> = {}) {
  const states: CalState[] = [];
  let vehicle!: SimVehicle;
  const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)), onCal: (s) => states.push(s), autoLoadParams: false });
  vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)), magCalMsPerPct: 2, ...simOpts });
  link.start();
  vehicle.start();
  cleanup.push(() => link.stop(), () => vehicle.stop());
  return { link, vehicle, states };
}

describe('accelerometer calibration', () => {
  it('walks through the six positions the autopilot asks for', async () => {
    const { link, vehicle } = setup();
    await until(() => link.vehicle !== null);
    expect(await link.cal.startAccel()).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    const seen: number[] = [];
    for (let pos = 1; pos <= 6; pos++) {
      await until(() => link.cal.state.accel.phase === 'position' && link.cal.state.accel.position === pos);
      seen.push(pos);
      await link.cal.confirmAccelPosition();
    }
    await until(() => link.cal.state.accel.phase === 'success');
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    expect(link.cal.state.accel.messages).toContain('Place vehicle on its BACK and press any key.');
    expect(link.cal.state.accel.messages.at(-1)).toBe('Calibration successful');
    expect(vehicle.param('INS_ACCOFFS_X')).toBeCloseTo(0.0731);
  });

  it('reports failure', async () => {
    const { link } = setup({ accelCalFail: true });
    await until(() => link.vehicle !== null);
    await link.cal.startAccel();
    for (let pos = 1; pos <= 6; pos++) {
      await until(() => link.cal.state.accel.position === pos);
      await link.cal.confirmAccelPosition();
    }
    await until(() => link.cal.state.accel.phase === 'failed');
  });

  it('is refused while armed, and level calibration sets the trim', async () => {
    const { link, vehicle } = setup();
    await until(() => link.vehicle !== null);
    await link.arm(true, true);
    expect(await link.cal.startAccel()).toBe(MAV_RESULT.MAV_RESULT_DENIED);
    expect(link.cal.state.accel.phase).toBe('failed');
    await link.arm(false);
    expect(await link.cal.levelCal()).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    expect(vehicle.param('AHRS_TRIM_X')).toBeCloseTo(0.0042);
  });
});

describe('compass calibration', () => {
  it('tracks progress of every compass and finishes with their reports', async () => {
    const { link, vehicle, states } = setup();
    await until(() => link.vehicle !== null);
    expect(await link.cal.startCompass()).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.cal.state.compass.phase === 'done');
    const c = link.cal.state.compass;
    expect(c.progress.map((p) => p.id)).toEqual([0, 1]); // COMPASS_DEV_ID3 = 0: no third compass
    expect(c.reports.map((r) => r.status)).toEqual([MAG_CAL_STATUS.MAG_CAL_SUCCESS, MAG_CAL_STATUS.MAG_CAL_SUCCESS]);
    expect(c.reports[0]).toMatchObject({ autosaved: true, offsets: [42.5, -118.25, 23.75] });
    expect(c.reports[1].fitness).toBeCloseTo(8.6);
    expect(states.some((s) => s.compass.progress.some((p) => p.pct > 0 && p.pct < 100))).toBe(true);
    expect(vehicle.param('COMPASS_OFS2_X')).toBeCloseTo(52.5);
  });

  it('can be cancelled', async () => {
    const { link } = setup({ magCalMsPerPct: 50 });
    await until(() => link.vehicle !== null);
    await link.cal.startCompass();
    await until(() => link.cal.state.compass.progress.length > 0);
    expect(await link.cal.cancelCompass()).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    expect(link.cal.state.compass.phase).toBe('cancelled');
  });
});

describe('motor test', () => {
  it('spins the motor at the requested test step for the requested time', async () => {
    const { link } = setup();
    await until(() => link.vehicle !== null);
    // Quad X: step C (3) is motor 2, on output 2 (SERVO2_FUNCTION = Motor 2)
    expect(await link.cal.motorTest(3, 7, 1)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.vehicle!.servo[1] === 1070);
    expect(link.vehicle!.servo[0]).toBe(1000);
    expect(link.vehicle!.servo[2]).toBe(1000);
    await until(() => link.vehicle!.servo[1] === 1000, 3000);
  });

  it('runs a sequence and is refused while armed', async () => {
    const { link } = setup();
    await until(() => link.vehicle !== null);
    await link.cal.motorTest(1, 5, 0.3, 4);
    await until(() => link.vehicle!.servo[0] === 1050);
    await until(() => link.vehicle!.servo[2] === 1050, 3000); // step D = motor 3
    await link.arm(true, true);
    expect(await link.cal.motorTest(1, 5, 1)).toBe(MAV_RESULT.MAV_RESULT_FAILED);
  });
});
