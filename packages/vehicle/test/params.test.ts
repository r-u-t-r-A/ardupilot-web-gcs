import { afterEach, describe, expect, it } from 'vitest';
import { MAV_PARAM_TYPE } from '@gcs/mavlink';
import { SimVehicle, type SimVehicleOptions } from '@gcs/mock-vehicle';
import {
  GcsLink, ParamSetError, diffParams, formatParamFile, formatParamValue, packParams, parseParamFile,
  unpackParams, type ParamEvent,
} from '../src/index.ts';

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
  const events: ParamEvent[] = [];
  let vehicle!: SimVehicle;
  const link = new GcsLink({
    send: (b) => queueMicrotask(() => vehicle.receive(b)),
    onParams: (e) => events.push(e),
  });
  vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)), ...simOpts });
  link.start();
  vehicle.start();
  cleanup.push(() => link.stop(), () => vehicle.stop());
  const loaded = () => events.find((e) => e.kind === 'loaded') as Extract<ParamEvent, { kind: 'loaded' }> | undefined;
  return { link, vehicle, events, loaded };
}

const { MAV_PARAM_TYPE_INT8: I8, MAV_PARAM_TYPE_INT16: I16, MAV_PARAM_TYPE_INT32: I32, MAV_PARAM_TYPE_REAL32: F } = MAV_PARAM_TYPE;

describe('param.pck', () => {
  const sample = [
    { name: 'ATC_RAT_PIT_D', value: 0.0036, type: F, defaultValue: 0.0036 },
    { name: 'ATC_RAT_PIT_I', value: 0.2, type: F, defaultValue: 0.135 },
    { name: 'ATC_RAT_PIT_P', value: 0.135, type: F, defaultValue: 0.135 },
    { name: 'BATT_CAPACITY', value: 5200, type: I32, defaultValue: 3300 },
    { name: 'FRAME_CLASS', value: -1, type: I8, defaultValue: 0 },
    { name: 'RTL_ALT_FINAL', value: -2000, type: I16, defaultValue: 0 },
    { name: 'ABCDEFGHIJKLMNOP', value: 1, type: I8, defaultValue: 1 },
    { name: 'ABCDEFGHIJKLMNOQ', value: 2, type: I8, defaultValue: 2 }, // common prefix > 15 chars
  ];

  it('round-trips, with and without defaults and padding', () => {
    for (const withDefaults of [false, true]) {
      for (const blockSize of [undefined, 7, 110]) {
        const r = unpackParams(packParams(sample, { withDefaults, blockSize }))!;
        expect(r).not.toBeNull();
        expect(r.params.map((p) => p.name)).toEqual(sample.map((p) => p.name));
        r.params.forEach((p, i) => {
          expect(p.value).toBeCloseTo(sample[i].value, 6);
          expect(p.type).toBe(sample[i].type);
          if (withDefaults) expect(p.defaultValue).toBeCloseTo(sample[i].defaultValue, 6);
          else expect(p.defaultValue).toBeUndefined();
        });
      }
    }
  });

  it('decodes a hand-built file byte for byte', () => {
    // magic 0x671b, 2 params of 2 total
    // FRAME_CLASS int8 = 1:  type 0x01, len ((11-1)<<4)|0 = 0xa0, name, value 0x01
    // FRAME_TYPE int8 = 3:   shares "FRAME_" (6) -> len ((4-1)<<4)|6 = 0x36, "TYPE", 0x03
    const bytes = Uint8Array.from([
      0x1b, 0x67, 2, 0, 2, 0,
      0x01, 0xa0, ...new TextEncoder().encode('FRAME_CLASS'), 0x01,
      0, 0, // padding
      0x01, 0x36, ...new TextEncoder().encode('TYPE'), 0x03,
    ]);
    expect(unpackParams(bytes)!.params).toEqual([
      { name: 'FRAME_CLASS', value: 1, type: I8 },
      { name: 'FRAME_TYPE', value: 3, type: I8 },
    ]);
  });

  it('rejects truncated or corrupt files', () => {
    const f = packParams(sample);
    expect(unpackParams(f.subarray(0, f.length - 3))).toBeNull();
    expect(unpackParams(Uint8Array.from([0x00, 0x00, 0, 0, 0, 0]))).toBeNull();
    const bad = f.slice();
    bad[6] = 0x07; // unknown type
    expect(unpackParams(bad)).toBeNull();
  });
});

describe('ParamManager against the mock vehicle', () => {
  it('loads all parameters over MAVFTP, with defaults', async () => {
    const { vehicle, loaded, link } = setup();
    await until(() => !!loaded());
    expect(loaded()!.method).toBe('ftp');
    expect(loaded()!.params.length).toBe(vehicle.params.length);
    expect(link.params.params.get('BATT_CAPACITY')).toMatchObject({ value: 5200, defaultValue: 3300 });
    expect(vehicle.received).not.toContain('PARAM_REQUEST_LIST');
  });

  it('fills gaps when MAVFTP packets are lost (25% loss)', { timeout: 20_000 }, async () => {
    const { vehicle, loaded, link } = setup({ dropFtpEvery: 4 });
    await until(() => !!loaded());
    expect(loaded()!.method).toBe('ftp');
    expect(link.params.params.size).toBe(vehicle.params.length);
    expect(link.params.params.get('SERVO16_TRIM')?.value).toBe(1500);
  });

  it('falls back to PARAM_REQUEST_LIST without MAVFTP, re-requesting dropped values', async () => {
    const { vehicle, loaded, link } = setup({ noFtp: true, dropParamEvery: 9 });
    await until(() => !!loaded());
    expect(loaded()!.method).toBe('list');
    expect(link.params.params.size).toBe(vehicle.params.length);
    expect(vehicle.received).toContain('PARAM_REQUEST_READ');
    expect([...link.params.params.keys()]).toEqual(vehicle.params.map((p) => p.name)); // index order
  });

  it('writes a value and confirms the echo', async () => {
    const { vehicle, loaded, link } = setup();
    await until(() => !!loaded());
    const p = await link.params.set('ATC_RAT_RLL_P', 0.15);
    expect(p.value).toBeCloseTo(0.15, 6);
    expect(vehicle.params.find((x) => x.name === 'ATC_RAT_RLL_P')!.value).toBeCloseTo(0.15, 6);
  });

  it('reports when the autopilot stores something other than what was asked', async () => {
    const { loaded, link } = setup();
    await until(() => !!loaded());
    await expect(link.params.set('FRAME_CLASS', 300)).rejects.toBeInstanceOf(ParamSetError); // int8 clamps to 127
    expect(link.params.params.get('FRAME_CLASS')!.value).toBe(127);
    await expect(link.params.set('NOT_A_PARAM', 1)).rejects.toThrow(/Unknown/);
  });

  it('emits changes made by someone else', async () => {
    const { vehicle, loaded, events } = setup();
    await until(() => !!loaded());
    vehicle.receive(new (await import('@gcs/mavlink')).MavlinkSerializer(254, 190).encode('PARAM_SET', { param_id: 'RTL_ALT', param_value: 3000, param_type: I32 }));
    await until(() => events.some((e) => e.kind === 'changed' && e.param.name === 'RTL_ALT' && e.param.value === 3000));
  });
});

describe('.param files', () => {
  it('parses Mission Planner, MAVProxy and QGC layouts', () => {
    const r = parseParamFile([
      '# saved by Mission Planner',
      'RTL_ALT,1500',
      'ATC_RAT_RLL_P 0.135   # MAVProxy style comment',
      '1\t1\tBATT_CAPACITY\t5200\t6',
      'FORMAT_VERSION,120',
      'BROKEN_LINE,abc',
      '',
    ].join('\r\n'));
    expect([...r.values]).toEqual([['RTL_ALT', 1500], ['ATC_RAT_RLL_P', 0.135], ['BATT_CAPACITY', 5200]]);
    expect(r.skipped).toEqual(['FORMAT_VERSION']);
    expect(r.errors).toHaveLength(1);
  });

  it('writes shortest float32 values, sorted', () => {
    expect(formatParamValue(F, Math.fround(0.1))).toBe('0.1');
    expect(formatParamValue(F, Math.fround(0.0036))).toBe('0.0036');
    expect(formatParamValue(I32, 5200)).toBe('5200');
    const text = formatParamFile([
      { name: 'RTL_ALT', value: 1500, type: I32 },
      { name: 'ATC_RAT_RLL_P', value: Math.fround(0.135), type: F },
    ]);
    expect(text).toBe('ATC_RAT_RLL_P,0.135\nRTL_ALT,1500\n');
    expect([...parseParamFile(text).values]).toEqual([['ATC_RAT_RLL_P', 0.135], ['RTL_ALT', 1500]]);
  });

  it('diffs against the vehicle using stored precision', () => {
    const vehicle = new Map([
      ['ATC_RAT_RLL_P', { name: 'ATC_RAT_RLL_P', value: Math.fround(0.135), type: F }],
      ['RTL_ALT', { name: 'RTL_ALT', value: 1500, type: I32 }],
    ]);
    const file = new Map([['ATC_RAT_RLL_P', 0.135], ['RTL_ALT', 2000], ['NEW_PARAM', 1]]);
    expect(diffParams(vehicle, file)).toEqual([
      { name: 'NEW_PARAM', file: 1 },
      { name: 'RTL_ALT', current: 1500, file: 2000 },
    ]);
  });
});

describe('device ids', async () => {
  const { decodeDeviceId, describeDeviceId } = await import('../src/index.ts');
  it('decodes bus, address and compass type', () => {
    const id = (0x0a << 16) | (0x0e << 8) | (1 << 3) | 1; // IST8310, address 0x0e, I2C bus 1
    expect(decodeDeviceId(id, 'compass')).toEqual({ busType: 'I2C', bus: 1, address: 0x0e, devtype: 0x0a, name: 'IST8310' });
    expect(describeDeviceId(id, 'compass')).toBe('IST8310 · I2C bus 1, address 0x0e');
    const can = (0x11 << 16) | (124 << 8) | (0 << 3) | 3; // RM3100 on DroneCAN node 124
    expect(describeDeviceId(can, 'compass')).toBe('RM3100 · DroneCAN bus 0, node 124');
    expect(describeDeviceId(0, 'compass')).toBe('');
  });
});

describe('requestRead', () => {
  it('re-reads named parameters and reports changes', async () => {
    const { vehicle, loaded, link, events } = setup();
    await until(() => !!loaded());
    vehicle.params.find((p) => p.name === 'INS_ACCOFFS_X')!.value = 0.5; // changed silently on the vehicle
    link.params.requestRead(['INS_ACCOFFS_X', 'NOT_A_PARAM']);
    await until(() => events.some((e) => e.kind === 'changed' && e.param.name === 'INS_ACCOFFS_X' && e.param.value === 0.5));
  });
});
