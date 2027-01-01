import { demoFlightLog } from './dataflash.ts';
import {
  ACCELCAL_VEHICLE_POS, COPTER_MODE, MAG_CAL_STATUS, MAV_AUTOPILOT, MAV_CMD, MAV_MODE_FLAG, MAV_PROTOCOL_CAPABILITY, MAV_RESULT, MAV_SEVERITY, MAV_STATE,
  MAV_TYPE, MESSAGE_IDS, PLANE_MODE, MavlinkParser, MavlinkSerializer, type MessageMap, type MessageName,
} from '@gcs/mavlink';
import { FTP_MAX_DATA, FtpErr, FtpOp, decodeFtp, encodeFtp, motorLayout, motorOutputs, packParams, storedValue, type FtpPacket } from '@gcs/vehicle';
import { copterParams, type MockParam } from './params.ts';
import { demoCanBus, type SimCanBus } from './canbus.ts';

/** Canberra Model Aircraft Club, ArduPilot SITL's default location. */
const HOME: [number, number] = [-35.363261, 149.16523];

export interface SimVehicleOptions {
  send(bytes: Uint8Array): void;
  /**
   * A fixed-wing instead of a copter: starts armed, cruising level at 18 m/s and 50 % throttle.
   * Lowering SIM_ENGINE_MUL (as in ArduPilot SITL) makes it need more throttle for the same speed.
   */
  plane?: boolean;
  sysid?: number;
  /** Ignore this many COMMAND_LONGs before answering (exercises GCS retries). */
  dropCommands?: number;
  /** Refuse to arm (simulates a failed pre-arm check). */
  prearmFail?: boolean;
  /** Don't advertise MAVFTP (forces the PARAM_REQUEST_LIST path). */
  noFtp?: boolean;
  /** Drop every Nth PARAM_VALUE of a PARAM_REQUEST_LIST stream. */
  dropParamEvery?: number;
  /** Drop every Nth MAVFTP data packet. */
  dropFtpEvery?: number;
  /** Make the six-position accelerometer calibration fail at the end. */
  accelCalFail?: boolean;
  /** Milliseconds per 1% of compass calibration progress (default 30). */
  magCalMsPerPct?: number;
  /** PREFLIGHT_REBOOT_SHUTDOWN: param1 = 1 reboot, 3 reboot into the bootloader. */
  onReboot?(toBootloader: boolean): void;
  /** PREFLIGHT_REBOOT_SHUTDOWN param1 = 6: into the MCU's ROM (DFU) bootloader; the link goes silent. */
  onRomBootloader?(): void;
  /** The DroneCAN bus on CAN1 (default: a GPS and an airspeed sensor). */
  canBus?: SimCanBus;
  /** Drop every Nth mission protocol message we send (exercises retries). */
  dropMissionEvery?: number;
  /** Older firmware: only the MISSION_SET_CURRENT message, not MAV_CMD_DO_SET_MISSION_CURRENT. */
  noSetMissionCurrentCmd?: boolean;
  /** DataFlash logs on the "SD card" (default: two generated flights, built on first use). */
  logs?: Uint8Array[];
  /** Drop every Nth LOG_DATA (exercises gap filling). */
  dropLogEvery?: number;
}

export interface SimMissionItem {
  frame: number; command: number; current: number; autocontinue: number;
  param1: number; param2: number; param3: number; param4: number; x: number; y: number; z: number;
}

const ACCEL_PROMPTS: Record<number, string> = {
  1: 'Place vehicle level and press any key.',
  2: 'Place vehicle on its LEFT side and press any key.',
  3: 'Place vehicle on its RIGHT side and press any key.',
  4: 'Place vehicle nose DOWN and press any key.',
  5: 'Place vehicle nose UP and press any key.',
  6: 'Place vehicle on its BACK and press any key.',
};

/**
 * A minimal fake ArduCopter: heartbeats, telemetry streams, STATUSTEXT, and the
 * commands the GCS link layer uses. Not a flight simulator; use ArduPilot SITL for that.
 */
export class SimVehicle {
  readonly parser = new MavlinkParser();
  readonly serializer: MavlinkSerializer;
  armed = false;
  customMode = COPTER_MODE.COPTER_MODE_STABILIZE as number;
  streaming = false;
  received: string[] = [];
  /** Every command received; `frame` is set if it came as a COMMAND_INT. */
  readonly commands: { command: number; params: number[]; frame?: number }[] = [];
  missionCurrent = 0;
  /** Safety switch state (SET_MODE with the safety flag); undefined = never set. */
  safetyOn?: boolean;
  readonly params: MockParam[];
  private paramIndex: Map<string, number>;
  private ftpFile?: Uint8Array;
  readonly canBus: SimCanBus;
  /** Stored missions by mission type (0 mission, 1 fence, 2 rally); positions as *1e7 ints like ArduPilot. */
  readonly missions = new Map<number, SimMissionItem[]>([[0, []], [1, []], [2, []]]);
  private missionUpload?: { type: number; count: number; items: SimMissionItem[]; next: number; timer: ReturnType<typeof setInterval>; last: number };
  private missionSent = 0;
  /** CAN bus being forwarded to the GCS (MAV_CMD_CAN_FORWARD), 0 = none; stops 5 s after the last request. */
  canForwardBus = 0;
  private canForwardUntil = 0;
  /** Position the accel calibration is waiting for (undefined = not calibrating). */
  accelCalPos?: number;
  private magCal?: { pct: number[]; timer: ReturnType<typeof setInterval> };
  /** Running motor test: outputs until `until`. */
  private motorTest?: { first: number; count: number; pwm: number; seconds: number; start: number };
  /** RC_CHANNELS_OVERRIDE values in use, by channel index. */
  private overrides = new Map<number, { us: number; at: number }>();
  private ftpSent = 0;
  private listSent = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private logList?: Uint8Array[];
  private logTransfer?: { id: number; ofs: number; end: number; timer: ReturnType<typeof setInterval> };
  private logSent = 0;
  /** LOG_REQUEST_END received (ArduPilot resumes logging). */
  logEnds = 0;
  private t0 = Date.now();
  private dropCommands: number;

  constructor(private readonly opts: SimVehicleOptions) {
    this.serializer = new MavlinkSerializer(opts.sysid ?? 1, 1);
    this.dropCommands = opts.dropCommands ?? 0;
    this.params = copterParams(opts.plane);
    this.paramIndex = new Map(this.params.map((p, i) => [p.name, i]));
    if (opts.plane) {
      this.armed = true;
      this.customMode = PLANE_MODE.PLANE_MODE_CRUISE;
    }
    this.canBus = opts.canBus ?? demoCanBus();
    this.canBus.tap = (f) => {
      if (this.canForwardBus !== 1 || Date.now() > this.canForwardUntil) return;
      const data = new Uint8Array(8);
      data.set(f.data);
      this.send('CAN_FRAME', { target_system: 255, target_component: 190, bus: 0, len: f.data.length, id: (f.id | 0x80000000) >>> 0, data });
    };
  }

  start(): void {
    this.canBus.start();
    this.timers.push(setInterval(() => this.heartbeat(), 1000));
    this.timers.push(setInterval(() => this.streaming && this.fast(), 100));
    this.timers.push(setInterval(() => this.streaming && this.slow(), 500));
    this.heartbeat();
    this.banner();
  }

  private lastBanner = 0;
  private lastPrearmReport = -100;
  /** Boot banner. Re-sent when a GCS starts requesting streams, so late-attaching GCSes see it. */
  private banner(): void {
    if (Date.now() - this.lastBanner < 500) return; // one GCS connecting sends several stream requests at once
    this.lastBanner = Date.now();
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, `${this.opts.plane ? 'ArduPlane' : 'ArduCopter'} V4.6.0 (mock)`);
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'Here4FC 00330039 31335108 34343730'); // board name + serial, as ArduPilot sends
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, this.opts.plane ? 'Airspeed 1 healthy' : 'Frame: QUAD/X');
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
    if (this.missionUpload) clearInterval(this.missionUpload.timer);
    this.canBus.stop();
    if (this.magCal) clearInterval(this.magCal.timer);
    if (this.logTransfer) clearInterval(this.logTransfer.timer);
  }

  param(name: string): number | undefined {
    const i = this.paramIndex.get(name);
    return i === undefined ? undefined : this.params[i].value;
  }
  setParam(name: string, value: number): void {
    const i = this.paramIndex.get(name);
    if (i === undefined) return;
    this.params[i].value = value;
    this.sendParam(i, 65535);
  }

  private toGcs(command: number, param1: number): void {
    this.send('COMMAND_LONG', { target_system: 255, target_component: 190, command, param1 });
  }

  send<K extends MessageName>(name: K, data: Partial<MessageMap[K]>): void {
    if (this.opts.plane && this.param('MOCK_SILENT')) return;
    this.opts.send(this.serializer.encode(name, data));
  }

  /** Sends text the way ArduPilot does: chunks of 50 chars sharing a non-zero id when long. */
  statustext(severity: number, text: string): void {
    if (text.length <= 50) {
      this.send('STATUSTEXT', { severity, text, id: 0 });
      return;
    }
    const id = 1 + Math.floor(Math.random() * 60000);
    for (let i = 0, seq = 0; i <= text.length; i += 50, seq++) {
      this.send('STATUSTEXT', { severity, text: text.slice(i, i + 50), id, chunk_seq: seq });
      if (i + 50 > text.length) break;
    }
  }

  receive(bytes: Uint8Array): void {
    for (const m of this.parser.push(bytes)) {
      this.received.push(m.name);
      if (m.name === 'REQUEST_DATA_STREAM') {
        this.streaming = true;
        this.banner();
      }
      if (m.name === 'RC_CHANNELS_OVERRIDE' && m.sysid === this.param('SYSID_MYGCS')) this.onOverride(m.data);
      if (m.name === 'COMMAND_LONG') this.onCommand(m.data);
      if (m.name === 'TIMESYNC' && m.data.tc1 === 0n) this.send('TIMESYNC', { tc1: BigInt(Date.now()) * 1_000_000n, ts1: m.data.ts1 });
      if (m.name === 'COMMAND_INT') {
        const { x, y, z, frame, ...d } = m.data;
        this.onCommand({ ...d, confirmation: 0, param5: x, param6: y, param7: z }, frame);
      }
      if (m.name === 'SET_MODE' && m.data.base_mode === MAV_MODE_FLAG.MAV_MODE_FLAG_SAFETY_ARMED) this.safetyOn = m.data.custom_mode === 1;
      if (m.name === 'MISSION_SET_CURRENT') {
        this.missionCurrent = m.data.seq;
        this.send('MISSION_CURRENT', { seq: m.data.seq });
      }
      if (m.name === 'PARAM_REQUEST_LIST') this.streamParams();
      if (m.name === 'PARAM_REQUEST_READ') {
        const i = m.data.param_index >= 0 ? m.data.param_index : this.paramIndex.get(m.data.param_id);
        if (i !== undefined && this.params[i]) this.sendParam(i);
      }
      if (m.name === 'PARAM_SET') this.onParamSet(m.data);
      if (m.name === 'FILE_TRANSFER_PROTOCOL') this.onFtp(decodeFtp(m.data.payload));
      if (m.name === 'MISSION_REQUEST_LIST') this.missionSend('MISSION_COUNT', { target_system: 255, target_component: 190, count: this.missionItems(m.data.mission_type).length, mission_type: m.data.mission_type });
      if (m.name === 'MISSION_REQUEST_INT' || m.name === 'MISSION_REQUEST') this.sendMissionItem(m.data.seq, m.data.mission_type);
      if (m.name === 'MISSION_COUNT') this.startMissionUpload(m.data.count, m.data.mission_type);
      if (m.name === 'LOG_REQUEST_LIST') this.sendLogList(m.data.start, m.data.end);
      if (m.name === 'LOG_REQUEST_DATA') this.startLogData(m.data.id, m.data.ofs, m.data.count);
      if (m.name === 'LOG_REQUEST_END') this.stopLogData(true);
      if (m.name === 'LOG_ERASE') {
        this.stopLogData(false);
        this.logList = [];
      }
      if (m.name === 'MISSION_ITEM_INT') this.receiveMissionItem(m.data);
      if (m.name === 'MISSION_CLEAR_ALL') {
        this.missions.set(m.data.mission_type, []);
        this.send('MISSION_ACK', { target_system: 255, target_component: 190, type: 0, mission_type: m.data.mission_type });
      }
      if (m.name === 'CAN_FRAME' && m.data.bus === 0 && this.canForwardBus === 1 && m.data.id & 0x80000000) {
        // Frames from the GCS go out on the bus (the autopilot transmits them)
        this.canBus.transmit(null, { id: (m.data.id & 0x1fffffff) >>> 0, data: m.data.data.slice(0, m.data.len) });
      }
    }
  }

  /** As ArduPilot: channels 1-8 and 9-16 encode "ignore" and "release" differently, 17 and 18 are not used. */
  private onOverride(d: MessageMap['RC_CHANNELS_OVERRIDE']): void {
    for (let i = 0; i < 16; i++) {
      const v = (d as unknown as Record<string, number>)[`chan${i + 1}_raw`];
      if (v === 65535 || (i >= 8 && v === 0)) continue;
      if (v === 0 || v === 65534) this.overrides.delete(i);
      else this.overrides.set(i, { us: v, at: Date.now() });
    }
  }
  /** Channel (1-based) override in force, if any; expires after RC_OVERRIDE_TIME. */
  override(channel: number): number | undefined {
    const o = this.overrides.get(channel - 1);
    const timeout = this.param('RC_OVERRIDE_TIME') ?? 3;
    return o && !((this.param('RC_OPTIONS') ?? 0) & 2) && (timeout < 0 || Date.now() - o.at < timeout * 1000) ? o.us : undefined;
  }

  private ack(command: number, result: MAV_RESULT): void {
    this.send('COMMAND_ACK', { command, result, target_system: 255, target_component: 190 });
  }

  private onCommand(c: MessageMap['COMMAND_LONG'], frame?: number): void {
    if (this.dropCommands > 0) {
      this.dropCommands--;
      return;
    }
    this.commands.push({ command: c.command, params: [c.param1, c.param2, c.param3, c.param4, c.param5, c.param6, c.param7], frame });
    switch (c.command) {
      case MAV_CMD.MAV_CMD_COMPONENT_ARM_DISARM:
        if (c.param1 === 1 && !this.armed && c.param2 !== 21196 && this.prearmFailures().length) {
          this.reportPrearm();
          this.ack(c.command, MAV_RESULT.MAV_RESULT_FAILED);
          return;
        }
        this.armed = c.param1 === 1;
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.heartbeat();
        return;
      case MAV_CMD.MAV_CMD_DO_SET_MODE:
        this.customMode = c.param2;
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.heartbeat();
        return;
      case MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION:
        if (this.armed) return this.ack(c.command, MAV_RESULT.MAV_RESULT_DENIED);
        if (c.param5 === 1) {
          this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
          this.askAccelPosition(1);
          return;
        }
        if (c.param3 === 1) {
          // Ground pressure calibration also zeroes the airspeed sensor offset (ArduPilot)
          if (this.param('ARSPD_TYPE')) this.setParam('ARSPD_OFFSET', 200);
          this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'Airspeed 1 calibrated');
          return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        }
        if (c.param5 === 2) {
          this.setParam('AHRS_TRIM_X', 0.0042);
          this.setParam('AHRS_TRIM_Y', -0.0031);
          this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'Trim OK: roll=0.24 pitch=-0.18');
          return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        }
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
      case MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS: {
        const pos = this.accelCalPos;
        if (pos === undefined || c.param1 !== pos) return this.ack(c.command, MAV_RESULT.MAV_RESULT_FAILED);
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        setTimeout(() => {
          if (pos < 6) return this.askAccelPosition(pos + 1);
          this.accelCalPos = undefined;
          if (this.opts.accelCalFail) {
            this.statustext(MAV_SEVERITY.MAV_SEVERITY_CRITICAL, 'Calibration FAILED');
            this.toGcs(MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS, ACCELCAL_VEHICLE_POS.ACCELCAL_VEHICLE_POS_FAILED);
            return;
          }
          this.setParam('INS_ACCOFFS_X', 0.0731);
          this.setParam('INS_ACCOFFS_Y', -0.0412);
          this.setParam('INS_ACCOFFS_Z', 0.1987);
          this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'Calibration successful');
          this.toGcs(MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS, ACCELCAL_VEHICLE_POS.ACCELCAL_VEHICLE_POS_SUCCESS);
        }, 150); // "sampling"
        return;
      }
      case MAV_CMD.MAV_CMD_DO_START_MAG_CAL:
        if (this.armed) return this.ack(c.command, MAV_RESULT.MAV_RESULT_DENIED);
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.startMagCal();
        return;
      case MAV_CMD.MAV_CMD_DO_CANCEL_MAG_CAL:
        if (this.magCal) clearInterval(this.magCal.timer);
        this.magCal = undefined;
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
      case MAV_CMD.MAV_CMD_DO_ACCEPT_MAG_CAL:
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
      case MAV_CMD.MAV_CMD_DO_MOTOR_TEST: {
        // ArduPilot refuses motor tests while armed
        if (this.armed) return this.ack(c.command, MAV_RESULT.MAV_RESULT_FAILED);
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.motorTest = c.param3 > 0 && c.param4 > 0
          ? { first: c.param1, count: Math.max(1, c.param5), pwm: Math.round(1000 + c.param3 * 10), seconds: c.param4, start: Date.now() }
          : undefined;
        return;
      }
      case MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN:
        if (this.armed) return this.ack(c.command, MAV_RESULT.MAV_RESULT_DENIED);
        if (c.param1 === 6) {
          this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
          this.stop();
          setTimeout(() => this.opts.onRomBootloader?.(), 50);
          return;
        }
        if (c.param1 !== 1 && c.param1 !== 3) return this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.stop();
        setTimeout(() => this.opts.onReboot?.(c.param1 === 3), 50);
        return;
      case MAV_CMD.MAV_CMD_DO_SET_MISSION_CURRENT:
        if (this.opts.noSetMissionCurrentCmd) return this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
        this.missionCurrent = c.param1;
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
      case MAV_CMD.MAV_CMD_DO_REPOSITION:
        // A position doesn't fit COMMAND_LONG's floats: ArduPilot takes this one as COMMAND_INT only
        if (frame === undefined) return this.ack(c.command, MAV_RESULT.MAV_RESULT_COMMAND_INT_ONLY);
        if (c.param2 & 1) this.customMode = this.opts.plane ? PLANE_MODE.PLANE_MODE_GUIDED : COPTER_MODE.COPTER_MODE_GUIDED;
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.heartbeat();
        return;
      case MAV_CMD.MAV_CMD_DO_CHANGE_SPEED:
      case MAV_CMD.MAV_CMD_DO_DIGICAM_CONTROL:
      case MAV_CMD.MAV_CMD_MISSION_START:
      case MAV_CMD.MAV_CMD_BATTERY_RESET:
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
      case MAV_CMD.MAV_CMD_DO_SEND_BANNER:
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.lastBanner = 0;
        this.banner();
        return;
      case MAV_CMD.MAV_CMD_CAN_FORWARD:
        if (c.param1 > 2) return this.ack(c.command, MAV_RESULT.MAV_RESULT_FAILED);
        this.canForwardBus = c.param1;
        this.canForwardUntil = Date.now() + 5000;
        return this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
      case MAV_CMD.MAV_CMD_RUN_PREARM_CHECKS:
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.reportPrearm();
        return;
      case MAV_CMD.MAV_CMD_REQUEST_MESSAGE:
        if (c.param1 === MESSAGE_IDS.HOME_POSITION) {
          this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
          this.send('HOME_POSITION', { latitude: Math.round(HOME[0] * 1e7), longitude: Math.round(HOME[1] * 1e7), altitude: 584_000, q: [1, 0, 0, 0] });
          return;
        }
        if (c.param1 !== MESSAGE_IDS.AUTOPILOT_VERSION) {
          this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
          return;
        }
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.send('AUTOPILOT_VERSION', {
          flight_sw_version: (4 << 24) | (6 << 16) | (0 << 8) | 255,
          flight_custom_version: new TextEncoder().encode('abcdef12'),
          board_version: 1043 << 16, // bootloader board id in the upper 16 bits (1043 = Here4FC)
          vendor_id: 0x1209,
          product_id: 0x5741,
          capabilities: this.opts.noFtp ? 0xfbefn & ~BigInt(MAV_PROTOCOL_CAPABILITY.MAV_PROTOCOL_CAPABILITY_FTP) : 0xfbefn,
        });
        return;
      default:
        this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
    }
  }

  private askAccelPosition(pos: number): void {
    this.accelCalPos = pos;
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_CRITICAL, ACCEL_PROMPTS[pos]);
    this.toGcs(MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS, pos);
  }

  /** Compasses with a device id calibrate; progress then a report each, like ArduPilot's CompassCalibrator. */
  private startMagCal(): void {
    if (this.magCal) clearInterval(this.magCal.timer);
    const ids = [0, 1, 2].filter((i) => (this.param(i === 0 ? 'COMPASS_DEV_ID' : `COMPASS_DEV_ID${i + 1}`) ?? 0) !== 0);
    const pct = ids.map(() => 0);
    const timer = setInterval(() => {
      ids.forEach((id, k) => {
        if (pct[k] > 100) return;
        pct[k] = Math.min(100, pct[k] + 1 + k); // second compass a bit faster
        const status = pct[k] < 50 ? MAG_CAL_STATUS.MAG_CAL_RUNNING_STEP_ONE : MAG_CAL_STATUS.MAG_CAL_RUNNING_STEP_TWO;
        this.send('MAG_CAL_PROGRESS', { compass_id: id, cal_mask: (1 << ids.length) - 1, cal_status: status, attempt: 1, completion_pct: pct[k], completion_mask: new Uint8Array(10) });
        if (pct[k] === 100) {
          pct[k] = 101;
          const ofs: [number, number, number] = [42.5 + id * 10, -118.25 - id * 5, 23.75 + id];
          const suffix = id === 0 ? '' : String(id + 1);
          ['X', 'Y', 'Z'].forEach((a, j) => this.setParam(`COMPASS_OFS${suffix}_${a}`, ofs[j]));
          this.send('MAG_CAL_REPORT', {
            compass_id: id, cal_mask: (1 << ids.length) - 1, cal_status: MAG_CAL_STATUS.MAG_CAL_SUCCESS, autosaved: 1,
            fitness: 6.5 + id * 2.1, ofs_x: ofs[0], ofs_y: ofs[1], ofs_z: ofs[2], diag_x: 1.01, diag_y: 0.99, diag_z: 1.0,
            orientation_confidence: 8.4, old_orientation: 0, new_orientation: 0, scale_factor: 1,
          });
        }
      });
      if (pct.every((p) => p > 100)) {
        clearInterval(timer);
        this.magCal = undefined;
      }
    }, this.opts.magCalMsPerPct ?? 30);
    this.magCal = { pct, timer };
  }

  // ---- log download (server side, like ArduPilot's AP_Logger MAVLink log transfer) ----

  get logs(): Uint8Array[] {
    return (this.logList ??= this.opts.logs ?? [demoFlightLog(60, 1), demoFlightLog(150, 2)]);
  }

  private sendLogList(start: number, end: number) {
    const logs = this.logs;
    if (!logs.length) return this.send('LOG_ENTRY', { id: 0, num_logs: 0, last_log_num: 0, time_utc: 0, size: 0 });
    for (let id = Math.max(1, start); id <= Math.min(end, logs.length); id++) {
      this.send('LOG_ENTRY', { id, num_logs: logs.length, last_log_num: logs.length, time_utc: 1764900000 + id * 3600, size: logs[id - 1].length });
    }
  }

  private startLogData(id: number, ofs: number, count: number) {
    this.stopLogData(false);
    const log = this.logs[id - 1];
    if (!log) return;
    const end = Math.min(log.length, ofs + count);
    const timer = setInterval(() => {
      const tr = this.logTransfer;
      if (!tr) return;
      for (let n = 0; n < 30; n++) {
        const len = Math.max(0, Math.min(90, tr.end - tr.ofs));
        const data = new Uint8Array(90);
        data.set(log.subarray(tr.ofs, tr.ofs + len));
        if (!(this.opts.dropLogEvery && ++this.logSent % this.opts.dropLogEvery === 0)) this.send('LOG_DATA', { id, ofs: tr.ofs, count: len, data });
        tr.ofs += len;
        if (len < 90 || tr.ofs >= tr.end) {
          this.stopLogData(false);
          return;
        }
      }
    }, 10);
    this.logTransfer = { id, ofs, end, timer };
  }

  private stopLogData(ended: boolean) {
    if (this.logTransfer) clearInterval(this.logTransfer.timer);
    this.logTransfer = undefined;
    if (ended) this.logEnds++;
  }

  // ---- mission protocol (server side, like ArduPilot's GCS_MAVLink mission handling) ----

  private missionSend<K extends MessageName>(name: K, data: Partial<MessageMap[K]>) {
    if (this.opts.dropMissionEvery && ++this.missionSent % this.opts.dropMissionEvery === 0) return;
    this.send(name, data);
  }

  /** As ArduPilot: a mission's item 0 is always the current home. */
  missionItems(type: number): SimMissionItem[] {
    const items = this.missions.get(type) ?? [];
    if (type !== 0) return items;
    const home: SimMissionItem = { frame: 0, command: 16, current: 0, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, x: Math.round(HOME[0] * 1e7), y: Math.round(HOME[1] * 1e7), z: 584 };
    return [home, ...items];
  }

  private sendMissionItem(seq: number, type: number) {
    const it = this.missionItems(type)[seq];
    if (!it) return this.send('MISSION_ACK', { target_system: 255, target_component: 190, type: 13 /* INVALID_SEQUENCE */, mission_type: type });
    this.missionSend('MISSION_ITEM_INT', { target_system: 255, target_component: 190, seq, mission_type: type, ...it });
  }

  private startMissionUpload(count: number, type: number) {
    if (this.missionUpload) clearInterval(this.missionUpload.timer);
    if (count > 700) return this.send('MISSION_ACK', { target_system: 255, target_component: 190, type: 4 /* NO_SPACE */, mission_type: type });
    const up = { type, count, items: [] as SimMissionItem[], next: 0, last: Date.now(), timer: setInterval(() => {
      // ArduPilot re-requests an item that didn't arrive
      if (Date.now() - up.last > 400) this.requestMissionItem();
    }, 200) };
    this.missionUpload = up;
    this.requestMissionItem();
  }

  private requestMissionItem() {
    const up = this.missionUpload!;
    up.last = Date.now();
    this.missionSend('MISSION_REQUEST_INT', { target_system: 255, target_component: 190, seq: up.next, mission_type: up.type });
  }

  private receiveMissionItem(d: MessageMap['MISSION_ITEM_INT']) {
    const up = this.missionUpload;
    if (!up || d.mission_type !== up.type || d.seq !== up.next) return; // duplicates are ignored
    up.items.push({ frame: d.frame, command: d.command, current: d.current, autocontinue: d.autocontinue, param1: d.param1, param2: d.param2, param3: d.param3, param4: d.param4, x: d.x, y: d.y, z: d.z });
    up.next++;
    if (up.next < up.count) return this.requestMissionItem();
    clearInterval(up.timer);
    this.missionUpload = undefined;
    // Item 0 (home) is not stored as a mission item
    this.missions.set(up.type, up.type === 0 ? up.items.slice(1) : up.items);
    this.send('MISSION_ACK', { target_system: 255, target_component: 190, type: 0, mission_type: up.type });
  }

  /** Like ArduPilot: arming is refused while the accelerometers are uncalibrated (all offsets 0). */
  prearmFailures(): string[] {
    const out: string[] = [];
    const v = (n: string) => this.params[this.paramIndex.get(n)!]?.value;
    if (this.opts.prearmFail || (v('INS_ACCOFFS_X') === 0 && v('INS_ACCOFFS_Y') === 0 && v('INS_ACCOFFS_Z') === 0)) {
      out.push('Accels not calibrated');
    }
    return out;
  }

  private reportPrearm(): void {
    for (const f of this.prearmFailures()) this.statustext(MAV_SEVERITY.MAV_SEVERITY_CRITICAL, `PreArm: ${f}`);
  }

  // ---- parameters --------------------------------------------------------------

  private sendParam(i: number, index = i): void {
    const p = this.params[i];
    this.send('PARAM_VALUE', { param_id: p.name, param_value: p.value, param_type: p.type, param_count: this.params.length, param_index: index });
  }

  /** Streams the whole list in small batches, like ArduPilot's rate-limited sender. */
  private streamParams(): void {
    let i = 0;
    const batch = () => {
      for (let n = 0; n < 50 && i < this.params.length; n++, i++) {
        if (this.opts.dropParamEvery && ++this.listSent % this.opts.dropParamEvery === 0) continue;
        this.sendParam(i);
      }
      if (i < this.params.length) setTimeout(batch, 2);
    };
    batch();
  }

  private onParamSet(d: MessageMap['PARAM_SET']): void {
    const i = this.paramIndex.get(d.param_id);
    if (i === undefined) return; // ArduPilot ignores unknown names
    const p = this.params[i];
    if (p.name !== 'FORMAT_VERSION') {
      // ArduPilot constrains to the storage type, e.g. INT8 keeps -128..127
      const limits: Record<number, [number, number]> = { 2: [-128, 127], 4: [-32768, 32767] };
      const [lo, hi] = limits[p.type] ?? [-Infinity, Infinity];
      p.value = Math.min(hi, Math.max(lo, storedValue(p.type, d.param_value)));
    }
    this.sendParam(i);
  }

  // ---- MAVFTP (just enough of ArduPilot's server for @PARAM/param.pck) ------------

  private ftpReply(req: FtpPacket, r: Partial<FtpPacket>, seqOffset = 1): void {
    this.send('FILE_TRANSFER_PROTOCOL', {
      target_network: 0, target_system: 255, target_component: 190,
      payload: encodeFtp({ session: req.session, reqOpcode: req.opcode, ...r, seq: (req.seq + seqOffset) & 0xffff }),
    });
  }
  private ftpNak(req: FtpPacket, err: FtpErr): void {
    this.ftpReply(req, { opcode: FtpOp.Nak, data: Uint8Array.of(err), size: 1 });
  }
  /** Returns false if this data packet should be "lost". */
  private ftpKeep(): boolean {
    return !(this.opts.dropFtpEvery && ++this.ftpSent % this.opts.dropFtpEvery === 0);
  }

  private onFtp(req: FtpPacket): void {
    switch (req.opcode) {
      case FtpOp.ResetSessions:
      case FtpOp.TerminateSession:
        this.ftpFile = undefined;
        return this.ftpReply(req, { opcode: FtpOp.Ack, size: 0 });
      case FtpOp.OpenFileRO: {
        const path = new TextDecoder().decode(req.data);
        if (this.ftpFile) return this.ftpNak(req, FtpErr.NoSessionsAvailable);
        if (!path.startsWith('@PARAM/param.pck')) return this.ftpNak(req, FtpErr.FileNotFound);
        this.ftpFile = packParams(this.params, { withDefaults: path.includes('withdefaults=1'), blockSize: 110 });
        const size = new Uint8Array(4);
        new DataView(size.buffer).setUint32(0, this.ftpFile.length, true);
        return this.ftpReply(req, { opcode: FtpOp.Ack, session: 0, data: size, size: 4 });
      }
      case FtpOp.ReadFile: {
        const f = this.ftpFile;
        if (!f) return this.ftpNak(req, FtpErr.InvalidSession);
        if (req.offset >= f.length) return this.ftpNak(req, FtpErr.EOF);
        const data = f.subarray(req.offset, req.offset + Math.min(req.size, FTP_MAX_DATA));
        if (this.ftpKeep()) this.ftpReply(req, { opcode: FtpOp.Ack, offset: req.offset, data, size: data.length });
        return;
      }
      case FtpOp.BurstReadFile: {
        const f = this.ftpFile;
        if (!f) return this.ftpNak(req, FtpErr.InvalidSession);
        const size = Math.min(req.size, FTP_MAX_DATA);
        let off = req.offset;
        for (let n = 1; n <= 30; n++) {
          if (off >= f.length) return this.ftpNak(req, FtpErr.EOF);
          const data = f.subarray(off, off + size);
          const last = n === 30 && off + data.length < f.length;
          if (this.ftpKeep()) this.ftpReply(req, { opcode: FtpOp.Ack, offset: off, data, size: data.length, burstComplete: last ? 1 : 0 }, n);
          off += data.length;
        }
        if (off >= f.length) this.ftpNak(req, FtpErr.EOF);
        return;
      }
      default:
        return this.ftpNak(req, FtpErr.UnknownCommand);
    }
  }

  private heartbeat(): void {
    this.send('HEARTBEAT', {
      type: this.opts.plane ? MAV_TYPE.MAV_TYPE_FIXED_WING : MAV_TYPE.MAV_TYPE_QUADROTOR,
      autopilot: MAV_AUTOPILOT.MAV_AUTOPILOT_ARDUPILOTMEGA,
      base_mode: MAV_MODE_FLAG.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | (this.armed ? MAV_MODE_FLAG.MAV_MODE_FLAG_SAFETY_ARMED : 0),
      custom_mode: this.customMode,
      system_status: this.armed ? MAV_STATE.MAV_STATE_ACTIVE : MAV_STATE.MAV_STATE_STANDBY,
    });
  }

  private fast(): void {
    const t = (Date.now() - this.t0) / 1000;
    this.send('ATTITUDE', {
      time_boot_ms: Math.round(t * 1000),
      roll: (this.opts.plane ? 0.05 : 0.25) * Math.sin(t), pitch: 0.15 * Math.sin(t * 0.7), yaw: ((t * 0.3) % (2 * Math.PI)) - Math.PI,
    });
    // Sticks moving slowly; ch5 = flight mode switch, ch7 = a 2-position switch
    const stick = (phase: number) => Math.round(1500 + 400 * Math.sin(t * 0.8 + phase));
    // Throttle (ch3) sweeps its full 1100-1900 range every ~4 s
    this.send('RC_CHANNELS', {
      time_boot_ms: Math.round(t * 1000), chancount: 8, rssi: 220,
      chan1_raw: stick(0), chan2_raw: stick(1.5), chan3_raw: Math.round(1100 + 400 * (1 + Math.sin(t * 1.6))), chan4_raw: stick(3),
      chan5_raw: 1165, chan6_raw: 1500, chan7_raw: 1000, chan8_raw: 2000,
      chan9_raw: 65535, chan10_raw: 65535, chan11_raw: 65535, chan12_raw: 65535, chan13_raw: 65535, chan14_raw: 65535,
      chan15_raw: 65535, chan16_raw: 65535, chan17_raw: 65535, chan18_raw: 65535,
      ...Object.fromEntries([...this.overrides.keys()].flatMap((i) => (this.override(i + 1) === undefined ? [] : [[`chan${i + 1}_raw`, this.override(i + 1)]]))),
    });
    const mt = this.motorTest;
    const elapsed = mt ? (Date.now() - mt.start) / 1000 : 0;
    if (mt && elapsed >= mt.seconds * mt.count) this.motorTest = undefined;
    const step = this.motorTest ? mt!.first + Math.floor(elapsed / mt!.seconds) : 0; // test sequence: 1 = motor A
    const testing = step ? this.testOutput(step) : 0; // 1-based output under test
    const motor = (n: number) => (this.armed ? Math.round(1150 + 40 * Math.sin(t * 2 + n)) : testing === n + 1 ? mt!.pwm : 1000);
    this.send('SERVO_OUTPUT_RAW', {
      time_usec: Math.round(t * 1e6) >>> 0, port: 0,
      servo1_raw: motor(0), servo2_raw: motor(1), servo3_raw: motor(2), servo4_raw: motor(3),
      servo5_raw: 0, servo6_raw: 0, servo7_raw: 0, servo8_raw: 0,
    });
  }

  /**
   * The output a motor test step drives. As in AP_MotorsMatrix::_output_test_seq, step n is the
   * motor whose test order is n (quad X: C = motor 2), output on the SERVOx with that Motor function.
   */
  private testOutput(step: number): number {
    const layout = motorLayout(this.param('FRAME_CLASS') ?? 0, this.param('FRAME_TYPE') ?? 0);
    const motor = layout?.motors.find((m) => m.testOrder === step)?.number ?? step;
    return motorOutputs((n) => this.param(n), [motor]).get(motor) ?? 0;
  }

  private slow(): void {
    const t = (Date.now() - this.t0) / 1000;
    const altRel = this.opts.plane ? 100 : 0;
    const lat = HOME[0] + 0.0002 * Math.sin(t / 10);
    const lon = HOME[1] + 0.0002 * Math.cos(t / 10);
    this.send('GLOBAL_POSITION_INT', {
      time_boot_ms: Math.round(t * 1000), lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7),
      alt: 584_000 + altRel * 1000, relative_alt: altRel * 1000, hdg: Math.round(((t * 17) % 360) * 100),
    });
    this.send('GPS_RAW_INT', { fix_type: 3, satellites_visible: 14, eph: 80, lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7) });
    const throttle = !this.armed ? 0 : this.opts.plane ? Math.min(100, Math.round(50 / Math.max(0.1, this.param('SIM_ENGINE_MUL') ?? 1))) : 35;
    const speed = this.opts.plane ? this.param('MOCK_AIRSPEED') ?? 18 : 0;
    this.send('VFR_HUD', { airspeed: speed, groundspeed: speed, alt: 584 + altRel, climb: 0, throttle, heading: Math.round((t * 17) % 360) });
    const airspeedSensor = this.opts.plane && this.param('ARSPD_USE') ? 0x10 : 0;
    const sensors = 0x3220fc0f | airspeedSensor; // includes BATTERY (bit 25) and PREARM_CHECK (bit 28)
    this.send('SYS_STATUS', {
      voltage_battery: 12_480 - Math.round(t), current_battery: this.armed ? 850 : 40, battery_remaining: 87,
      onboard_control_sensors_present: sensors, onboard_control_sensors_enabled: sensors,
      onboard_control_sensors_health: this.prearmFailures().length ? sensors & ~0x10000000 : sensors,
    });
    // Sensors report only when configured, as on ArduPilot
    if (this.param('RNGFND1_TYPE')) {
      this.send('DISTANCE_SENSOR', { min_distance: this.param('RNGFND1_MIN_CM') || 20, max_distance: this.param('RNGFND1_MAX_CM') || 700, current_distance: Math.round(150 + 50 * Math.sin(t)), type: 0, id: 0, orientation: this.param('RNGFND1_ORIENT') ?? 25, signal_quality: 100 });
    }
    if (this.param('ARSPD_TYPE')) {
      const pa = 2 + Math.sin(t) * 0.5; // a little noise around zero wind
      this.send('SCALED_PRESSURE', { press_abs: 1013.25, press_diff: (pa - (this.param('ARSPD_OFFSET') ?? 0) / 100) / 100, temperature: 2150, temperature_press_diff: 2310 });
    }
    if (this.param('FLOW_TYPE')) {
      this.send('OPTICAL_FLOW', { sensor_id: 0, flow_x: 3, flow_y: -2, flow_comp_m_x: 0.05, flow_comp_m_y: -0.02, quality: 180, ground_distance: 1.5, flow_rate_x: 0.12 * Math.sin(t), flow_rate_y: -0.08 });
    }
    this.send('EKF_STATUS_REPORT', { flags: 0x3ff, velocity_variance: 0.05, pos_horiz_variance: 0.08, pos_vert_variance: 0.12, compass_variance: 0.03, terrain_alt_variance: 0 });
    this.send('VIBRATION', { vibration_x: 4 + Math.random(), vibration_y: 5 + Math.random(), vibration_z: 9 + 2 * Math.random(), clipping_0: 0, clipping_1: 0, clipping_2: 0 });
    // ArduPilot repeats pre-arm failures every 30 s while disarmed
    if (!this.armed && Math.floor(t) % 30 === 0 && t - this.lastPrearmReport > 5) {
      this.lastPrearmReport = t;
      this.reportPrearm();
    }
  }
}
