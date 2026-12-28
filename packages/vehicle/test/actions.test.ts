import { afterEach, describe, expect, it } from 'vitest';
import { MAV_CMD, MAV_RESULT } from '@gcs/mavlink';
import { SimVehicle, type SimVehicleOptions } from '@gcs/mock-vehicle';
import { actionSupported, actionValueOk, DEFAULT_ACTIONS, GcsLink, runAction, VEHICLE_ACTIONS } from '../src/index.ts';

const until = async (cond: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
};

let cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.forEach((f) => f());
  cleanup = [];
});

async function setup(opts: Partial<SimVehicleOptions> = {}) {
  let vehicle!: SimVehicle;
  const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)), autoLoadParams: false });
  vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)), ...opts });
  link.start();
  vehicle.start();
  cleanup.push(() => link.stop(), () => vehicle.stop());
  await until(() => (link.vehicle?.gps.fixType ?? 0) >= 3 && link.vehicle!.position.lat !== 0);
  return { link, vehicle };
}
const byId = (id: string) => VEHICLE_ACTIONS.find((a) => a.id === id)!;
const last = (v: SimVehicle, command: MAV_CMD) => v.commands.filter((c) => c.command === command).at(-1);

describe('vehicle actions', () => {
  it('has unique ids, and asks before anything dangerous', () => {
    expect(new Set(VEHICLE_ACTIONS.map((a) => a.id)).size).toBe(VEHICLE_ACTIONS.length);
    for (const a of VEHICLE_ACTIONS.filter((x) => x.danger)) {
      expect(a.confirm, a.id).toBe(true);
      expect(DEFAULT_ACTIONS, a.id).not.toContain(a.id);
    }
  });

  it('offers only what the firmware supports', () => {
    expect(actionSupported(byId('abortLanding'), 'copter')).toBe(false);
    expect(actionSupported(byId('abortLanding'), 'plane')).toBe(true);
    expect(actionSupported(byId('rtl'), 'rover')).toBe(true);
    expect(actionSupported(byId('loiter'), 'sub')).toBe(false);
    expect(actionSupported(byId('reboot'), 'unknown')).toBe(true);
  });

  it('validates typed values', async () => {
    expect(actionValueOk(byId('changeSpeed'), '')).toBe(false); // an emptied number field
    expect(actionValueOk(byId('changeSpeed'), 0)).toBe(false);
    expect(actionValueOk(byId('changeSpeed'), NaN)).toBe(false);
    expect(actionValueOk(byId('setWaypoint'), 1.5)).toBe(false);
    expect(actionValueOk(byId('sendMessage'), ' ')).toBe(false);
    const { link, vehicle } = await setup();
    await expect(runAction(link, 'changeSpeed')).rejects.toThrow('Invalid value');
    expect(last(vehicle, MAV_CMD.MAV_CMD_DO_CHANGE_SPEED)).toBeUndefined();
  });

  it('switches modes', async () => {
    const { link } = await setup();
    expect(await runAction(link, 'rtl')).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.vehicle!.modeName === 'RTL');
  });

  it('changes altitude at the current position, with an integer position', async () => {
    const { link, vehicle } = await setup();
    const { lat, lon } = link.vehicle!.position;
    expect(await runAction(link, 'changeAlt', 35)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    const c = last(vehicle, MAV_CMD.MAV_CMD_DO_REPOSITION)!;
    expect(c.frame).toBe(3); // relative to home; undefined would mean COMMAND_LONG
    expect(c.params[1]).toBe(1);
    expect(c.params[3]).toBeNaN();
    expect(c.params[4] / 1e7).toBeCloseTo(lat, 3);
    expect(c.params[5] / 1e7).toBeCloseTo(lon, 3);
    expect(c.params[6]).toBe(35);
    await until(() => link.vehicle!.modeName === 'GUIDED');
  });

  it('refuses to change altitude without a position', async () => {
    const { link, vehicle } = await setup();
    link.vehicle!.gps.fixType = 1;
    await expect(runAction(link, 'changeAlt', 35)).rejects.toThrow('No GPS position');
    expect(last(vehicle, MAV_CMD.MAV_CMD_DO_REPOSITION)).toBeUndefined();
  });

  it('sets the current mission item, also on firmware without the command', async () => {
    for (const noSetMissionCurrentCmd of [false, true]) {
      const { link, vehicle } = await setup({ noSetMissionCurrentCmd });
      expect(await runAction(link, 'setWaypoint', 4)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
      expect(vehicle.missionCurrent).toBe(4);
      expect(vehicle.received.includes('MISSION_SET_CURRENT')).toBe(noSetMissionCurrentCmd);
      expect(await runAction(link, 'missionRestart')).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
      expect(vehicle.missionCurrent).toBe(0);
    }
  });

  it('sends the same commands as Mission Planner', async () => {
    const { link, vehicle } = await setup();
    const expected: [string, MAV_CMD, number[], (number | string)?][] = [
      ['changeSpeed', MAV_CMD.MAV_CMD_DO_CHANGE_SPEED, [0, 7.5], 7.5],
      ['missionStart', MAV_CMD.MAV_CMD_MISSION_START, []],
      ['abortLanding', MAV_CMD.MAV_CMD_DO_GO_AROUND, []],
      ['triggerCamera', MAV_CMD.MAV_CMD_DO_DIGICAM_CONTROL, [0, 0, 0, 0, 1]],
      ['preflightCalibration', MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION, [1, 0, 1]],
      ['batteryReset', MAV_CMD.MAV_CMD_BATTERY_RESET, [255, 100]],
      ['adsbIdent', MAV_CMD.MAV_CMD_DO_ADSB_OUT_IDENT, []],
      ['engineStart', MAV_CMD.MAV_CMD_DO_ENGINE_CONTROL, [1]],
      ['engineStop', MAV_CMD.MAV_CMD_DO_ENGINE_CONTROL, [0]],
      ['highLatencyOn', MAV_CMD.MAV_CMD_CONTROL_HIGH_LATENCY, [1]],
      ['highLatencyOff', MAV_CMD.MAV_CMD_CONTROL_HIGH_LATENCY, [0]],
      ['scriptingRestart', MAV_CMD.MAV_CMD_SCRIPTING, [3]],
      ['scriptingStop', MAV_CMD.MAV_CMD_SCRIPTING, [2]],
      ['formatSd', MAV_CMD.MAV_CMD_STORAGE_FORMAT, [1, 1]],
      ['parachute', MAV_CMD.MAV_CMD_DO_PARACHUTE, [2]],
      ['terminate', MAV_CMD.MAV_CMD_DO_FLIGHTTERMINATION, [1]],
      ['massStorage', MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [5]],
    ];
    for (const [id, command, params, value] of expected) {
      await runAction(link, id, value);
      expect(last(vehicle, command)?.params, id).toEqual([...params, 0, 0, 0, 0, 0, 0, 0].slice(0, 7));
    }
  });

  it('sends messages that have no acknowledgement', async () => {
    const { link, vehicle } = await setup();
    expect(await runAction(link, 'safetyOn')).toBeNull();
    await until(() => vehicle.safetyOn === true);
    expect(await runAction(link, 'safetyOff')).toBeNull();
    await until(() => vehicle.safetyOn === false);
    expect(await runAction(link, 'systemTime')).toBeNull();
    expect(await runAction(link, 'sendMessage', 'hello')).toBeNull();
    await until(() => ['SYSTEM_TIME', 'STATUSTEXT'].every((n) => vehicle.received.includes(n)));
  });
});
