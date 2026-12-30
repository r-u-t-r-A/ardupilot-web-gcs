import { afterEach, describe, expect, it } from 'vitest';
import { DataFlashLog, summarize } from '@gcs/dflog';
import { demoFlightLog } from '@gcs/mock-vehicle';
import { COPTER_MODE, MAV_CMD, MAV_RESULT, MavlinkSerializer } from '@gcs/mavlink';
import { SimVehicle, type SimVehicleOptions } from '@gcs/mock-vehicle';
import { CommandCancelledError, CommandTimeoutError, GcsLink, hasBatteryMonitor, modeList, newVehicle } from '../src/index.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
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

/** Wires a GcsLink to a SimVehicle through an async "wire" (like a real transport). */
function setup(simOpts: Partial<SimVehicleOptions> = {}, wire: (b: Uint8Array) => Uint8Array | null = (b) => b) {
  const texts: string[] = [];
  let vehicle!: SimVehicle;
  const link = new GcsLink({
    send: (b) => queueMicrotask(() => vehicle.receive(b)),
    onStatusText: (s) => texts.push(s.text),
  });
  vehicle = new SimVehicle({
    send: (b) => {
      const out = wire(b);
      if (out) queueMicrotask(() => link.receive(out));
    },
    ...simOpts,
  });
  link.start();
  vehicle.start();
  cleanup.push(() => link.stop(), () => vehicle.stop());
  return { link, vehicle, texts };
}

describe('GcsLink against the mock vehicle', () => {
  it('detects the vehicle, requests streams and reads AUTOPILOT_VERSION', async () => {
    const { link, vehicle } = setup();
    await until(() => link.vehicle?.version !== undefined);
    const v = link.vehicle!;
    expect(link.status).toBe('connected');
    expect(v.firmware).toBe('copter');
    expect(v.modeName).toBe('STABILIZE');
    expect(v.version).toMatchObject({ major: 4, minor: 6, patch: 0, type: 'official', gitHash: 'abcdef12', vendorId: 0x1209, boardId: 1043 });
    expect(vehicle.received).toContain('COMMAND_LONG'); // incl. MAV_CMD_DO_SEND_BANNER
    await until(() => link.vehicle?.boardName === 'Here4FC'); // from the banner it sends back
    expect(vehicle.received).toContain('HEARTBEAT');
    expect(vehicle.received).toContain('REQUEST_DATA_STREAM');
    await until(() => v.gps.satellites === 14 && v.battery.voltage > 12);
    expect(v.position.lat).toBeCloseTo(-35.363, 2);
  });

  it('ignores heartbeats from other ground stations', () => {
    const link = new GcsLink({ send: () => undefined });
    const otherGcs = new MavlinkSerializer(250, 190);
    link.receive(otherGcs.encode('HEARTBEAT', { type: 6, autopilot: 8 }));
    expect(link.vehicle).toBeNull();
  });

  it('arms, disarms and changes mode', async () => {
    const { link, vehicle } = setup();
    await until(() => link.vehicle !== null);
    expect(await link.arm(true)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.vehicle!.armed);
    expect(vehicle.armed).toBe(true);
    expect(await link.setMode(COPTER_MODE.COPTER_MODE_LOITER)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.vehicle!.modeName === 'LOITER');
    expect(await link.arm(false)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => !link.vehicle!.armed);
  });

  it('reports a refused arm as a result and surfaces the PreArm text', async () => {
    const { link, texts } = setup({ prearmFail: true });
    await until(() => link.vehicle !== null);
    expect(await link.arm(true)).toBe(MAV_RESULT.MAV_RESULT_FAILED);
    await until(() => texts.some((t) => t.startsWith('PreArm:')));
  });

  it('retries commands that get no ACK', async () => {
    const { link, vehicle } = setup({ dropCommands: 3 }); // AUTOPILOT_VERSION request + 2 arm attempts are dropped
    await until(() => link.vehicle !== null);
    const result = await link.command(400, [1], { timeoutMs: 100, retries: 5 });
    expect(result).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    expect(vehicle.armed).toBe(true);
  });

  it('times out when the vehicle never answers', async () => {
    const { link } = setup({ dropCommands: 1000 });
    await until(() => link.vehicle !== null);
    await expect(link.command(400, [1], { timeoutMs: 30, retries: 2 })).rejects.toBeInstanceOf(CommandTimeoutError);
  });

  it('serializes concurrent commands with the same id', async () => {
    const { link, vehicle } = setup();
    await until(() => link.vehicle !== null);
    const set = (mode: number) => link.command(MAV_CMD.MAV_CMD_DO_SET_MODE, [1, mode]);
    const results = await Promise.all([set(5), set(6), set(3)]);
    expect(results).toEqual([0, 0, 0]);
    expect(vehicle.customMode).toBe(3);
  });

  it('a disarm replaces an unanswered arm at once, and ignores its late ACK', async () => {
    let deaf = false;
    const { link, vehicle } = setup({}, (b) => (deaf ? null : b));
    await until(() => link.vehicle !== null);
    const arms = () => vehicle.commands.filter((c) => c.command === MAV_CMD.MAV_CMD_COMPONENT_ARM_DISARM).map((c) => c.params[0]);
    deaf = true;
    const arm = link.arm(true);
    arm.catch(() => undefined);
    await until(() => arms().length === 1);
    const disarm = link.arm(false);
    await until(() => arms().length === 2, 200);
    expect(vehicle.armed).toBe(false);
    await expect(arm).rejects.toBeInstanceOf(CommandCancelledError);
    vehicle.armed = true; // as if the disarm had been lost and only the arm got through
    deaf = false;
    vehicle.send('COMMAND_ACK', { command: MAV_CMD.MAV_CMD_COMPONENT_ARM_DISARM, result: 0, target_system: 255, target_component: 190 });
    expect(await disarm).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    expect(vehicle.armed).toBe(false);
    expect(arms().slice(1)).not.toContain(1); // no more arm retries
  });

  it('aborting stops the retries', async () => {
    const { link, vehicle } = setup({ dropCommands: 0 }, () => null);
    link.vehicle = newVehicle(1, 1);
    const stop = new AbortController();
    const mode = link.setMode(5, stop.signal);
    mode.catch(() => undefined);
    await until(() => vehicle.commands.length === 1);
    stop.abort();
    await expect(mode).rejects.toBeInstanceOf(CommandCancelledError);
    await sleep(1700);
    expect(vehicle.commands).toHaveLength(1);
  });

  it('reassembles chunked STATUSTEXT', async () => {
    const { link, vehicle, texts } = setup();
    await until(() => link.vehicle !== null);
    const long = 'PreArm: ' + 'x'.repeat(100) + ' end';
    vehicle.statustext(2, long);
    await until(() => texts.includes(long));
  });

  it('survives a noisy link', async () => {
    let n = 0;
    const noisy = (b: Uint8Array) => {
      n++;
      if (n % 7 === 0) return null; // drop a frame
      if (n % 5 === 0) {
        const c = b.slice();
        c[c.length - 3] ^= 0x5a; // corrupt
        return c;
      }
      return b;
    };
    const { link } = setup({}, noisy);
    await until(() => link.vehicle !== null);
    expect(await link.arm(true)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => link.parser.stats.crcErrors > 0);
  });

  it('reports link lost when heartbeats stop', async () => {
    const link = new GcsLink({ send: () => undefined, linkLostMs: 100 });
    link.start();
    cleanup.push(() => link.stop());
    link.receive(new MavlinkSerializer(1, 1).encode('HEARTBEAT', { type: 2, autopilot: 3 }));
    expect(link.status).toBe('connected');
    await until(() => link.status === 'lost', 2500);
  });

  it('tracks RC inputs, servo outputs, EKF, vibration and home', async () => {
    const { link } = setup();
    await until(() => !!link.vehicle?.home && !!link.vehicle.ekf && !!link.vehicle.vibe && link.vehicle.rc.count > 0, 8000);
    const v = link.vehicle!;
    expect(v.rc.channels).toHaveLength(8); // 65535 = unused channels trimmed by chancount
    expect(v.rc.channels[4]).toBe(1165);
    expect(v.rc.rssi).toBe(220);
    expect(v.servo.slice(0, 4)).toEqual([1000, 1000, 1000, 1000]); // disarmed
    expect(v.home).toEqual({ lat: -35.363261, lon: 149.16523, alt: 584 });
    expect(v.ekf!.posHoriz).toBeCloseTo(0.08);
    expect(v.vibe!.clip).toEqual([0, 0, 0]);
    expect(hasBatteryMonitor(v)).toBe(true);
    // As a real ArduPilot 4.7.1 with BATT_MONITOR = 0 reports it: present but not enabled
    expect(hasBatteryMonitor({ ...v, sensors: { ...v.sensors, enabled: v.sensors.enabled & ~0x02000000 } })).toBe(false);
  });

  it('follows the pre-arm state and reports why arming is refused', async () => {
    const { link, vehicle, texts } = setup();
    await until(() => link.vehicle?.prearmOk === true);
    // Zero accelerometer offsets = uncalibrated, as ArduPilot sees it
    for (const n of ['INS_ACCOFFS_X', 'INS_ACCOFFS_Y', 'INS_ACCOFFS_Z']) vehicle.params.find((p) => p.name === n)!.value = 0;
    await until(() => link.vehicle?.prearmOk === false, 2000);
    expect(await link.runPrearmChecks()).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED);
    await until(() => texts.includes('PreArm: Accels not calibrated'));
    expect(await link.arm(true)).toBe(MAV_RESULT.MAV_RESULT_FAILED);
    expect(await link.arm(true, true)).toBe(MAV_RESULT.MAV_RESULT_ACCEPTED); // forced
    await until(() => link.vehicle!.armed && link.vehicle!.servo[0] > 1000);
  });

  it('lists modes from the dialect enums', () => {
    expect(modeList('copter')).toContainEqual([16, 'POSHOLD']);
    expect(modeList('plane')).toContainEqual([10, 'AUTO']);
  });
});

describe('board name from the banner', async () => {
  const { boardNameFromBanner } = await import('../src/index.ts');
  it('takes the board from the serial-number line, as a real ArduCopter 4.7.1 sends it', () => {
    expect(boardNameFromBanner('Here4FC 00330039 31335108 34343730')).toBe('Here4FC');
    expect(boardNameFromBanner('CubeOrangePlus 003A0024 3133510F 37373539')).toBe('CubeOrangePlus');
    expect(boardNameFromBanner('ArduCopter V4.7.1 (4776a3fb)')).toBeUndefined();
    expect(boardNameFromBanner('IMU0: fast sampling 2.0kHz/2.0kHz')).toBeUndefined();
  });
});

describe('sensor health', async () => {
  const { MAV_SYS_STATUS_SENSOR } = await import('@gcs/mavlink');
  const { SENSOR_KEYS, unhealthySensors } = await import('../src/index.ts');
  it('names every sensor bit the dialect defines', () => {
    const bits = Object.values(MAV_SYS_STATUS_SENSOR).filter((v): v is number => typeof v === 'number');
    for (const b of bits) {
      if (b === MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_EXTENSION_USED) continue;
      expect(SENSOR_KEYS[b], `bit ${b}`).toMatch(/^[a-zA-Z0-9]+$/);
    }
  });
  it('reports AHRS and pre-arm as a real ArduCopter 4.7.1 did (regression: blank name and "CHECK")', () => {
    const present = 0x7323fc2f; // incl. AHRS (bit 21) and PREARM_CHECK (bit 28)
    const ahrs = MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_AHRS;
    const prearm = MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_PREARM_CHECK;
    expect(unhealthySensors({ present, enabled: present, health: present & ~ahrs & ~prearm })).toEqual(['ahrs', 'prearm']);
    // present but not enabled (e.g. battery without a monitor) is not "unhealthy"
    expect(unhealthySensors({ present, enabled: present & ~ahrs, health: present & ~ahrs })).toEqual([]);
    // bit 31 is a flag, not a sensor
    expect(unhealthySensors({ present: 0x80000000, enabled: 0x80000000, health: 0 })).toEqual([]);
  });
});

describe('sensor telemetry', () => {
  it('rangefinder, airspeed pressure and optical flow appear once configured', async () => {
    let vehicle!: SimVehicle;
    const link = new GcsLink({ send: (b) => queueMicrotask(() => vehicle.receive(b)), autoLoadParams: false });
    vehicle = new SimVehicle({ send: (b) => queueMicrotask(() => link.receive(b)) });
    link.start();
    vehicle.start();
    cleanup.push(() => link.stop(), () => vehicle.stop());
    await until(() => link.vehicle !== null && link.vehicle.gps.satellites > 0);
    expect(link.vehicle!.rangefinders).toEqual([]); // nothing configured yet
    expect(link.vehicle!.flow).toBeUndefined();
    vehicle.setParam('RNGFND1_TYPE', 8);
    vehicle.setParam('ARSPD_TYPE', 1);
    vehicle.setParam('FLOW_TYPE', 6);
    await until(() => link.vehicle!.rangefinders.length === 1 && !!link.vehicle!.flow && !!link.vehicle!.pressure, 3000);
    const rf = link.vehicle!.rangefinders[0];
    expect(rf.orientation).toBe(25);
    expect(rf.distance).toBeGreaterThan(0.9);
    expect(rf.max).toBe(7);
    expect(link.vehicle!.flow!.quality).toBe(180);
    expect(link.vehicle!.pressure!.tempC).toBeCloseTo(23.1);
  });
});

describe('reboot into the ROM (DFU) bootloader', () => {
  it('sends REBOOT_TO_ROM_BOOTLOADER (6) first; the vehicle goes away', async () => {
    let rom = 0;
    const { link } = setup({ onRomBootloader: () => rom++ });
    await until(() => link.vehicle?.version !== undefined);
    await link.rebootToRomBootloader();
    await until(() => rom === 1);
  });
});

describe('log download (LOG_REQUEST_LIST / LOG_REQUEST_DATA)', () => {
  it('lists logs and downloads one byte-identical, refilling dropped blocks; ends the transfer', async () => {
    const { link, vehicle } = setup({ dropLogEvery: 7, logs: [demoFlightLog(20, 3), demoFlightLog(40, 4)] });
    await until(() => link.vehicle?.version !== undefined);
    const list = await link.logs.list();
    expect(list.map((l) => [l.id, l.size])).toEqual([[1, vehicle.logs[0].length], [2, vehicle.logs[1].length]]);
    const progress: number[] = [];
    const bytes = await link.logs.download(list[1], (p) => progress.push(p.done));
    expect(Buffer.from(bytes).equals(Buffer.from(vehicle.logs[1]))).toBe(true);
    expect(progress.at(-1)).toBe(vehicle.logs[1].length);
    expect(vehicle.logEnds).toBe(1);
    // and it is a valid DataFlash log
    const log = new DataFlashLog(bytes);
    expect(log.count('ATT')).toBeGreaterThan(300);
    expect(summarize(log).modes.map((m) => m.mode)).toEqual([0, 2, 5, 6]);
  }, 20_000);

  it('cancels', async () => {
    const { link, vehicle } = setup({ logs: [demoFlightLog(300, 5)] });
    await until(() => link.vehicle?.version !== undefined);
    const [entry] = await link.logs.list();
    const ac = new AbortController();
    const p = link.logs.download(entry, (pr) => pr.done > 20_000 && ac.abort(), ac.signal);
    await expect(p).rejects.toThrow(/cancelled/);
    expect(vehicle.logEnds).toBe(1);
  });

  it('an empty SD card lists no logs; erase empties it', async () => {
    const { link } = setup({ logs: [demoFlightLog(10, 1)] });
    await until(() => link.vehicle?.version !== undefined);
    expect((await link.logs.list()).length).toBe(1);
    link.logs.erase();
    await new Promise((r) => setTimeout(r, 100));
    expect(await link.logs.list()).toEqual([]);
  });
});

describe('requestMessage', () => {
  it('a lost command ACK leaves no unhandled rejection behind (CI failure 2026-12-07)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      // Drop everything the vehicle sends after it has been detected: COMMAND_ACK and the message never arrive
      let detected = false;
      const { link } = setup({}, (b) => (detected ? null : b));
      await until(() => link.vehicle !== null);
      detected = true;
      await expect(link.requestMessage('HOME_POSITION', 300, { retries: 0, timeoutMs: 100 })).rejects.toThrow();
      await sleep(500); // past the 300 ms wait for the message itself
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
