import { afterEach, describe, expect, it } from 'vitest';
import { Mode, DroneCanGcs, type BusNode } from '../src/index.ts';
import { demoCanBus, SimVehicle } from '@gcs/mock-vehicle';
import { CanForwarder, GcsLink } from '@gcs/vehicle';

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

/** GCS directly on a simulated bus (no MAVLink in between). */
function onBus() {
  const bus = demoCanBus();
  const gcs = new DroneCanGcs({ send: (f) => bus.transmit(null, f) });
  bus.tap = (f) => queueMicrotask(() => gcs.receiveFrame(f));
  bus.start();
  gcs.start();
  cleanup.push(() => bus.stop(), () => gcs.stop());
  return { bus, gcs, gps: bus.peripherals.find((n) => n.node.nodeId === 124)! };
}
const named = (gcs: DroneCanGcs) => [...gcs.nodes.values()].filter((n) => n.info).map((n: BusNode) => [n.id, n.info!.name]);

describe('DroneCAN GCS on a simulated bus', () => {
  it('discovers nodes and reads their identity', async () => {
    const { gcs } = onBus();
    await until(() => named(gcs).length === 3);
    expect(named(gcs).sort()).toEqual([[10, 'org.ardupilot.mock_autopilot'], [124, 'org.ardupilot.mock_gps'], [125, 'org.ardupilot.mock_airspeed']].sort());
    const gps = gcs.nodes.get(124)!;
    expect(gps.info!.software_version).toMatchObject({ major: 1, minor: 7 });
    expect(gps.info!.hardware_version).toMatchObject({ major: 2, minor: 1 });
    expect(gps.status.mode).toBe(Mode.OPERATIONAL);
  });

  it('reads, writes, saves parameters; unsaved changes are lost on restart', async () => {
    const { gcs, gps } = onBus();
    await until(() => gcs.nodes.has(124));
    const params = await gcs.fetchParams(124);
    expect(params.map((p) => p.name)).toEqual(['CAN_NODE', 'CAN_BAUDRATE', 'GPS_TYPE', 'GPS_RATE_MS', 'COMPASS_ENABLE', 'BARO_ENABLE', 'LED_BRIGHTNESS', 'DEBUG']);
    expect(params.find((p) => p.name === 'GPS_RATE_MS')).toMatchObject({ value: { kind: 'int', value: 200n }, min: { kind: 'int', value: 50n } });
    expect(params.find((p) => p.name === 'LED_BRIGHTNESS')!.value).toEqual({ kind: 'real', value: 0.5 });

    // Out of range: the node clamps, and reports what it kept
    expect((await gcs.setParam(124, 'GPS_RATE_MS', { kind: 'int', value: 10n })).value).toEqual({ kind: 'int', value: 50n });
    await gcs.setParam(124, 'LED_BRIGHTNESS', { kind: 'real', value: 0.25 });
    expect(await gcs.saveParams(124)).toBe(true);
    await gcs.setParam(124, 'GPS_TYPE', { kind: 'int', value: 5n }); // not saved

    const uptimeBefore = gcs.nodes.get(124)!.status.uptime_sec;
    expect(await gcs.restart(124)).toBe(true);
    await sleep(1200);
    expect(gcs.nodes.get(124)!.status.uptime_sec).toBeLessThanOrEqual(uptimeBefore);
    const after = await gcs.fetchParams(124);
    expect(after.find((p) => p.name === 'LED_BRIGHTNESS')!.value).toEqual({ kind: 'real', value: 0.25 });
    expect(after.find((p) => p.name === 'GPS_TYPE')!.value).toEqual({ kind: 'int', value: 1n });
    expect(gps.saved.find((p) => p.name === 'GPS_RATE_MS')!.value).toEqual({ kind: 'int', value: 50n });
  });

  it('updates firmware: the node pulls the whole image and boots it', async () => {
    const { gcs, gps } = onBus();
    await until(() => !!gcs.nodes.get(124)?.info);
    const image = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff);
    const states: string[] = [];
    let maxServed = 0;
    await gcs.updateFirmware(124, image, (p) => {
      states.push(p.state);
      maxServed = Math.max(maxServed, p.served);
    });
    expect([...gps.received!]).toEqual([...image]);
    expect(maxServed).toBe(3000);
    expect([...new Set(states)]).toEqual(['starting', 'transferring', 'restarting', 'done']);
    expect(gcs.nodes.get(124)!.info!.software_version.minor).toBe(8); // new firmware identity
    expect(gcs.logs.some((l) => l.node === 124 && l.text === 'updated to 1.8')).toBe(true);
  }, 20_000);

  it('reports a failed update', async () => {
    const bus = demoCanBus();
    (bus.peripherals[1] as unknown as { opts: { failUpdateAt: number } }).opts.failUpdateAt = 1024;
    const gcs = new DroneCanGcs({ send: (f) => bus.transmit(null, f) });
    bus.tap = (f) => queueMicrotask(() => gcs.receiveFrame(f));
    bus.start();
    gcs.start();
    cleanup.push(() => bus.stop(), () => gcs.stop());
    await until(() => !!gcs.nodes.get(124)?.info);
    await expect(gcs.updateFirmware(124, new Uint8Array(4000))).rejects.toThrow(/abandoned the update at 1024 of 4000 bytes/);
  }, 20_000);
});

describe('DroneCAN through the autopilot (MAVLink CAN_FORWARD)', () => {
  it('relays the bus over MAVLink and back', async () => {
    let vehicle!: SimVehicle;
    const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)), autoLoadParams: false });
    vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)) });
    let gcs!: DroneCanGcs;
    const fwd = new CanForwarder(link, (f) => gcs.receiveFrame(f));
    gcs = new DroneCanGcs({ send: (f) => fwd.send(f) });
    link.start();
    vehicle.start();
    cleanup.push(() => link.stop(), () => vehicle.stop(), () => fwd.stop(), () => gcs.stop());
    await until(() => link.vehicle !== null);
    expect(await fwd.start(1)).toBe(0); // MAV_RESULT_ACCEPTED
    gcs.start();
    await until(() => named(gcs).length === 3);
    const params = await gcs.fetchParams(125);
    expect(params.map((p) => p.name)).toEqual(['CAN_NODE', 'ARSPD_TYPE', 'ARSPD_BUS']);
    expect(fwd.frames).toBeGreaterThan(10);
    expect(await fwd.start(3)).not.toBe(0); // no CAN3
  });
});

describe('nodes that do not answer GetNodeInfo', () => {
  it('are marked as not answering instead of loading forever', async () => {
    const bus = demoCanBus();
    // Node 10 (the "autopilot") keeps broadcasting NodeStatus but ignores requests
    bus.peripherals[0].node.onRequest({ id: 1 } as never, () => undefined);
    const gcs = new DroneCanGcs({ send: (f) => bus.transmit(null, f) });
    bus.tap = (f) => queueMicrotask(() => gcs.receiveFrame(f));
    bus.start();
    gcs.start();
    cleanup.push(() => bus.stop(), () => gcs.stop());
    await until(() => gcs.nodes.get(10)?.infoFailed === true, 6000);
    expect(gcs.nodes.get(10)!.info).toBeUndefined();
    expect(gcs.nodes.get(124)!.infoFailed).toBeFalsy();
  });
});
