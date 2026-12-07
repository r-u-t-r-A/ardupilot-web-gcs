import { afterEach, describe, expect, it } from 'vitest';
import { MAV_CMD, MAV_MISSION_TYPE } from '@gcs/mavlink';
import { SimVehicle, type SimVehicleOptions } from '@gcs/mock-vehicle';
import { GcsLink, MissionError, type WireMissionItem } from '../src/index.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 5000) => {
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
async function setup(opts: Partial<SimVehicleOptions> = {}) {
  let vehicle!: SimVehicle;
  const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)), autoLoadParams: false });
  vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)), ...opts });
  link.start();
  vehicle.start();
  cleanup.push(() => link.stop(), () => vehicle.stop());
  await until(() => link.vehicle !== null);
  return { link, vehicle };
}
const wp = (command: number, x = 0, y = 0, z = 0, p1 = 0): WireMissionItem => ({ frame: 3, command, current: 0, autocontinue: 1, param1: p1, param2: 0, param3: 0, param4: 0, x, y, z });

describe('mission protocol', () => {
  it('downloads an empty mission as just home', async () => {
    const { link } = await setup();
    const items = await link.mission.download();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ command: MAV_CMD.MAV_CMD_NAV_WAYPOINT, x: -35.363261, y: 149.16523 });
  });

  it('uploads and downloads a mission, positions exact to 1e-7 degrees', async () => {
    const { link, vehicle } = await setup();
    const mission = [
      wp(16, -35.36, 149.16, 584), // home slot
      wp(MAV_CMD.MAV_CMD_NAV_TAKEOFF, 0, 0, 20),
      wp(16, -35.3617864, 149.1647774, 30, 2),
      wp(MAV_CMD.MAV_CMD_DO_JUMP, 0, 0, 0, 2),
      wp(MAV_CMD.MAV_CMD_NAV_RETURN_TO_LAUNCH),
    ];
    const progress: number[] = [];
    await link.mission.upload(mission, MAV_MISSION_TYPE.MAV_MISSION_TYPE_MISSION, (p) => progress.push(p.done));
    expect(progress.at(-1)).toBe(5);
    expect(vehicle.missions.get(0)).toHaveLength(4); // home is not stored as an item
    const back = await link.mission.download();
    expect(back).toHaveLength(5);
    expect(back[2]).toMatchObject({ command: 16, frame: 3, x: -35.3617864, y: 149.1647774, z: 30, param1: 2 });
    expect(back.slice(1).map((i) => i.command)).toEqual([22, 16, 177, 20]);
  });

  it('survives lost messages in both directions', async () => {
    const { link } = await setup({ dropMissionEvery: 5 });
    const mission = [wp(16), ...Array.from({ length: 20 }, (_, i) => wp(16, -35 - i / 1000, 149 + i / 1000, 10 + i))];
    await link.mission.upload(mission);
    const back = await link.mission.download();
    expect(back.slice(1).map((i) => i.z)).toEqual(mission.slice(1).map((i) => i.z));
  }, 20_000);

  it('keeps fence and rally separate from the mission, and clears', async () => {
    const { link, vehicle } = await setup();
    await link.mission.upload([wp(MAV_CMD.MAV_CMD_NAV_RALLY_POINT, -35.1, 149.1, 50)], MAV_MISSION_TYPE.MAV_MISSION_TYPE_RALLY);
    expect(vehicle.missions.get(2)).toHaveLength(1);
    expect(await link.mission.download(MAV_MISSION_TYPE.MAV_MISSION_TYPE_MISSION)).toHaveLength(1);
    await link.mission.clear(MAV_MISSION_TYPE.MAV_MISSION_TYPE_RALLY);
    expect(await link.mission.download(MAV_MISSION_TYPE.MAV_MISSION_TYPE_RALLY)).toHaveLength(0);
  });

  it('reports why the vehicle refused a mission', async () => {
    const { link } = await setup();
    await expect(link.mission.upload(Array.from({ length: 701 }, () => wp(16)))).rejects.toThrow(MissionError);
    await expect(link.mission.upload(Array.from({ length: 701 }, () => wp(16)))).rejects.toThrow(/NO_SPACE/);
  });
});
