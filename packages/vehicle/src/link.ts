import {
  MavlinkParser, MavlinkSerializer, MAV_AUTOPILOT, MAV_CMD, MAV_DATA_STREAM, MAV_FRAME, MAV_MODE_FLAG, MAV_RESULT, MAV_SYS_STATUS_SENSOR, MAV_TYPE,
  MESSAGE_IDS, type AnyMavMessage, type MavMessage, type MessageMap, type MessageName,
} from '@gcs/mavlink';
import { firmwareForType, modeName } from './modes.ts';
import { ParamManager, type ParamEvent } from './params.ts';
import { CalibrationManager, type CalState } from './cal.ts';
import { MissionClient } from './mission.ts';
import { LogClient } from './logs.ts';
import { boardNameFromBanner, decodeVersion, newVehicle, type LinkSnapshot, type StatusText, type VehicleState } from './state.ts';

export interface GcsLinkOptions {
  /** Write raw bytes to the transport. `droppable`: skip it rather than queue it on a busy link. */
  send(bytes: Uint8Array, droppable?: boolean): void;
  /** Called (unthrottled) whenever the snapshot changed; the caller decides how often to publish. */
  onChange?(): void;
  onStatusText?(msg: StatusText): void;
  /** Heartbeat timeout before the link is reported lost. */
  linkLostMs?: number;
  /** Telemetry rates requested from the autopilot, Hz per MAV_DATA_STREAM group. */
  streamRates?: Partial<Record<MAV_DATA_STREAM, number>>;
  onParams?(e: ParamEvent): void;
  onCal?(s: CalState): void;
  /** Fetch all parameters as soon as a vehicle is found (default true). */
  autoLoadParams?: boolean;
}

export interface CommandOptions {
  timeoutMs?: number;
  retries?: number;
  /** Send as COMMAND_INT with this frame; params 5 and 6 are then integers (degrees x 1e7 for positions). */
  frame?: MAV_FRAME;
  /**
   * Replace a pending command with the same id (stop its retries, send this one now) instead of
   * waiting for it. ACKs only carry the id, so a late one may be the old command's: success then
   * needs `done()` to be true in a heartbeat well after sending.
   */
  supersede?: { done(): boolean };
  /** Aborting stops the retries. */
  signal?: AbortSignal;
  /** Called when the autopilot reports MAV_RESULT_IN_PROGRESS (progress 0-100 or 255 = unknown). */
  onProgress?(progress: number): void;
}

export class CommandTimeoutError extends Error {
  constructor(readonly command: number) {
    super(`No COMMAND_ACK for ${MAV_CMD[command] ?? command}`);
  }
}

export class CommandCancelledError extends Error {
  constructor(readonly command: number) {
    super(`${MAV_CMD[command] ?? command} was cancelled or replaced by a newer command`);
  }
}

/** Mission Planner's defaults (MainV2 / MAVLinkInterface stream rate requests). */
const DEFAULT_RATES: Partial<Record<MAV_DATA_STREAM, number>> = {
  [MAV_DATA_STREAM.MAV_DATA_STREAM_RAW_SENSORS]: 2,
  [MAV_DATA_STREAM.MAV_DATA_STREAM_EXTENDED_STATUS]: 2,
  [MAV_DATA_STREAM.MAV_DATA_STREAM_RC_CHANNELS]: 4, // RC_CHANNELS, SERVO_OUTPUT_RAW: live bars on the flight data screen
  [MAV_DATA_STREAM.MAV_DATA_STREAM_POSITION]: 3,
  [MAV_DATA_STREAM.MAV_DATA_STREAM_EXTRA1]: 10, // ATTITUDE
  [MAV_DATA_STREAM.MAV_DATA_STREAM_EXTRA2]: 4, // VFR_HUD
  [MAV_DATA_STREAM.MAV_DATA_STREAM_EXTRA3]: 2,
};

type Handler = (msg: AnyMavMessage) => void;

interface Pending {
  resolve(r: MAV_RESULT): void;
  onAck(result: MAV_RESULT, progress: number): void;
  cancel(): void;
}

const RAD = 180 / Math.PI;
const PREARM_BIT = MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_PREARM_CHECK;

/**
 * One MAVLink connection to one autopilot: parses incoming bytes, tracks vehicle state,
 * sends the GCS heartbeat, and provides request/acknowledge helpers.
 *
 * Environment-agnostic (no DOM): runs in the browser's link worker and in Node tests.
 */
export class GcsLink {
  readonly parser = new MavlinkParser();
  readonly serializer = new MavlinkSerializer();
  readonly statusTexts: StatusText[] = [];
  vehicle: VehicleState | null = null;
  status: LinkSnapshot['status'] = 'waiting';
  readonly params: ParamManager;
  readonly cal: CalibrationManager;
  readonly mission: MissionClient;
  readonly logs: LogClient;

  private handlers = new Map<number, Set<Handler>>();
  private active = new Map<number, Pending>();
  private chains = new Map<number, Promise<MAV_RESULT>>();
  /** Counts supersessions per command: queued commands of an older generation are dropped. */
  private generations = new Map<number, number>();
  /** When a command was given up: its ACK may still arrive, and be taken for the next one's. */
  private abandoned = new Map<number, number>();
  private lastHeartbeat = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private msgCount = 0;
  private messagesPerSecond = 0;
  private chunks = new Map<number, string>();
  private lastHomeRequest = 0;
  /** When the unanswered TIMESYNC requests were sent, ms. */
  private pings: number[] = [];
  private roundTrip?: number;

  constructor(private readonly opts: GcsLinkOptions) {
    this.params = new ParamManager(this, (e) => opts.onParams?.(e));
    this.cal = new CalibrationManager(this, (s) => opts.onCal?.(s));
    this.mission = new MissionClient(this);
    this.logs = new LogClient(this);
  }

  start(): void {
    this.stop();
    this.timers.push(setInterval(() => this.tick(), 1000));
    this.sendHeartbeat();
  }

  stop(): void {
    this.params.cancel();
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const p of [...this.active.values()]) p.resolve(MAV_RESULT.MAV_RESULT_FAILED);
    this.active.clear();
  }

  snapshot(): LinkSnapshot {
    return {
      status: this.status,
      messagesPerSecond: this.messagesPerSecond,
      crcErrors: this.parser.stats.crcErrors,
      delayMs: this.delayMs(),
      vehicle: this.vehicle,
    };
  }

  // ---- receive path -------------------------------------------------------------

  receive(bytes: Uint8Array): void {
    const msgs = this.parser.push(bytes);
    if (!msgs.length) return;
    let changed = false;
    for (const m of msgs) {
      this.msgCount++;
      changed = this.apply(m) || changed;
      const hs = this.handlers.get(m.msgid);
      if (hs) for (const h of hs) h(m);
    }
    if (changed) this.opts.onChange?.();
  }

  on<K extends MessageName>(name: K, cb: (msg: MavMessage<K>) => void): () => void {
    const id = MESSAGE_IDS[name];
    let set = this.handlers.get(id);
    if (!set) this.handlers.set(id, (set = new Set()));
    set.add(cb as Handler);
    return () => set!.delete(cb as Handler);
  }

  /** Resolves with the next matching message, or rejects after timeoutMs. */
  waitFor<K extends MessageName>(name: K, timeoutMs: number, match: (msg: MavMessage<K>) => boolean = () => true): Promise<MavMessage<K>> {
    return new Promise((resolve, reject) => {
      const off = this.on(name, (m) => {
        if (!this.isFromVehicle(m) || !match(m)) return;
        clearTimeout(timer);
        off();
        resolve(m);
      });
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for ${name}`));
      }, timeoutMs);
    });
  }

  isFromVehicle(m: { sysid: number; compid: number }): boolean {
    return !!this.vehicle && m.sysid === this.vehicle.sysid && m.compid === this.vehicle.compid;
  }

  /** Updates vehicle state; returns true if the snapshot changed. */
  private apply(m: AnyMavMessage): boolean {
    if (m.name === 'HEARTBEAT') return this.onHeartbeat(m);
    if (m.name === 'STATUSTEXT') {
      if (this.vehicle && m.sysid === this.vehicle.sysid) this.onStatusText(m);
      return false;
    }
    if (!this.isFromVehicle(m)) return false;
    const v = this.vehicle!;
    switch (m.name) {
      case 'TIMESYNC': {
        const sent = Number(m.data.ts1 / 1_000_000n);
        if (m.data.tc1 === 0n || !this.pings.includes(sent)) return false; // a request, or not our answer
        this.roundTrip = Math.max(0, Date.now() - sent);
        this.pings = this.pings.filter((t) => t > sent);
        return true;
      }
      case 'ATTITUDE':
        v.attitude = { roll: m.data.roll * RAD, pitch: m.data.pitch * RAD, yaw: m.data.yaw * RAD };
        return true;
      case 'GLOBAL_POSITION_INT':
        v.position = {
          lat: m.data.lat / 1e7, lon: m.data.lon / 1e7, altMsl: m.data.alt / 1000,
          altRel: m.data.relative_alt / 1000, heading: m.data.hdg === 65535 ? v.position.heading : m.data.hdg / 100,
        };
        return true;
      case 'GPS_RAW_INT':
        v.gps = { fixType: m.data.fix_type, satellites: m.data.satellites_visible, hdop: m.data.eph === 65535 ? 99.99 : m.data.eph / 100 };
        return true;
      case 'VFR_HUD':
        v.hud = { airspeed: m.data.airspeed, groundspeed: m.data.groundspeed, climb: m.data.climb, throttle: m.data.throttle };
        return true;
      case 'SYS_STATUS':
        v.battery = {
          voltage: m.data.voltage_battery === 65535 ? 0 : m.data.voltage_battery / 1000,
          current: m.data.current_battery < 0 ? 0 : m.data.current_battery / 100,
          remaining: m.data.battery_remaining,
        };
        v.sensors = {
          present: m.data.onboard_control_sensors_present,
          enabled: m.data.onboard_control_sensors_enabled,
          health: m.data.onboard_control_sensors_health,
        };
        if (m.data.onboard_control_sensors_present & PREARM_BIT) {
          v.prearmOk = (m.data.onboard_control_sensors_health & PREARM_BIT) !== 0;
        }
        return true;
      case 'RC_CHANNELS': {
        const d = m.data;
        const ch = [d.chan1_raw, d.chan2_raw, d.chan3_raw, d.chan4_raw, d.chan5_raw, d.chan6_raw, d.chan7_raw, d.chan8_raw,
          d.chan9_raw, d.chan10_raw, d.chan11_raw, d.chan12_raw, d.chan13_raw, d.chan14_raw, d.chan15_raw, d.chan16_raw,
          d.chan17_raw, d.chan18_raw].map((x) => (x === 65535 ? 0 : x));
        // chancount is the receiver's: overridden channels can lie beyond it
        v.rc = { channels: ch.slice(0, Math.max(d.chancount, 8, ...ch.map((x, i) => (x ? i + 1 : 0)))), rssi: d.rssi, count: d.chancount };
        return true;
      }
      case 'SERVO_OUTPUT_RAW': {
        if (m.data.port !== 0) return false; // outputs 17-32 come as port 1; not shown yet
        const d = m.data;
        v.servo = [d.servo1_raw, d.servo2_raw, d.servo3_raw, d.servo4_raw, d.servo5_raw, d.servo6_raw, d.servo7_raw, d.servo8_raw,
          d.servo9_raw, d.servo10_raw, d.servo11_raw, d.servo12_raw, d.servo13_raw, d.servo14_raw, d.servo15_raw, d.servo16_raw];
        return true;
      }
      case 'HOME_POSITION':
        v.home = { lat: m.data.latitude / 1e7, lon: m.data.longitude / 1e7, alt: m.data.altitude / 1000 };
        return true;
      case 'EKF_STATUS_REPORT':
        v.ekf = {
          flags: m.data.flags, velocity: m.data.velocity_variance, posHoriz: m.data.pos_horiz_variance,
          posVert: m.data.pos_vert_variance, compass: m.data.compass_variance, terrain: m.data.terrain_alt_variance,
        };
        return true;
      case 'DISTANCE_SENSOR': {
        const d = m.data;
        const rf = { id: d.id, distance: d.current_distance / 100, min: d.min_distance / 100, max: d.max_distance / 100, orientation: d.orientation, quality: d.signal_quality, updated: Date.now() };
        v.rangefinders = [...v.rangefinders.filter((r) => r.id !== d.id), rf].sort((a, b) => a.id - b.id);
        return true;
      }
      case 'SCALED_PRESSURE':
        // press_diff is hPa: only meaningful when an airspeed sensor is fitted
        v.pressure = { diffPa: m.data.press_diff * 100, tempC: (m.data.temperature_press_diff || m.data.temperature) / 100 };
        return true;
      case 'OPTICAL_FLOW':
        v.flow = {
          quality: m.data.quality, rateX: m.data.flow_rate_x, rateY: m.data.flow_rate_y,
          compX: m.data.flow_comp_m_x, compY: m.data.flow_comp_m_y, groundDistance: m.data.ground_distance,
        };
        return true;
      case 'VIBRATION':
        v.vibe = {
          x: m.data.vibration_x, y: m.data.vibration_y, z: m.data.vibration_z,
          clip: [m.data.clipping_0, m.data.clipping_1, m.data.clipping_2],
        };
        return true;
      case 'AUTOPILOT_VERSION':
        v.version = decodeVersion(m.data);
        return true;
      default:
        return false;
    }
  }

  private onHeartbeat(m: MavMessage<'HEARTBEAT'>): boolean {
    const d = m.data;
    if (!this.vehicle) {
      // First autopilot heartbeat wins; ignore other GCSes, gimbals, companions, etc.
      if (d.autopilot === MAV_AUTOPILOT.MAV_AUTOPILOT_INVALID || d.type === MAV_TYPE.MAV_TYPE_GCS) return false;
      this.vehicle = newVehicle(m.sysid, m.compid);
      this.onVehicleFound();
    } else if (!this.isFromVehicle(m)) {
      return false;
    }
    const v = this.vehicle;
    v.mavType = d.type;
    v.autopilot = d.autopilot;
    v.firmware = firmwareForType(d.type);
    v.armed = (d.base_mode & MAV_MODE_FLAG.MAV_MODE_FLAG_SAFETY_ARMED) !== 0;
    v.customMode = d.custom_mode;
    v.modeName = modeName(v.firmware, d.custom_mode);
    v.systemStatus = d.system_status;
    this.lastHeartbeat = Date.now();
    this.status = 'connected';
    return true;
  }

  private onVehicleFound(): void {
    this.requestStreams();
    // Older firmware may not answer; the UI then shows no version and params load without FTP.
    void this.requestMessage('AUTOPILOT_VERSION', 2000, { retries: 1 })
      .catch(() => undefined)
      .then(() => {
        // The boot banner names the board and firmware; ask for it as Mission Planner does
        void this.command(MAV_CMD.MAV_CMD_DO_SEND_BANNER, [], { retries: 1 }).catch(() => undefined);
        if (this.opts.autoLoadParams !== false && this.vehicle) void this.params.fetchAll();
      });
  }

  /** ArduPilot splits long STATUSTEXTs into 50-char chunks sharing a non-zero id. */
  private onStatusText(m: MavMessage<'STATUSTEXT'>): void {
    const { id, text, severity } = m.data;
    let full = text;
    if (id !== 0) {
      full = (this.chunks.get(id) ?? '') + text;
      if (text.length === 50) {
        this.chunks.set(id, full);
        return;
      }
      this.chunks.delete(id);
    }
    const board = boardNameFromBanner(full);
    if (board && this.vehicle && this.vehicle.boardName !== board) {
      this.vehicle.boardName = board;
      this.opts.onChange?.();
    }
    const st: StatusText = { time: Date.now(), severity, text: full };
    this.statusTexts.push(st);
    if (this.statusTexts.length > 500) this.statusTexts.shift();
    this.opts.onStatusText?.(st);
  }

  private tick(): void {
    this.messagesPerSecond = this.msgCount;
    this.msgCount = 0;
    if (this.status === 'connected' && Date.now() - this.lastHeartbeat > (this.opts.linkLostMs ?? 3000)) {
      this.status = 'lost';
    }
    this.sendHeartbeat();
    this.ping();
    this.maybeRequestHome();
    this.opts.onChange?.();
  }

  /**
   * How far behind the vehicle we are. Radios queue what they cannot send yet, so this grows when
   * we send more than the link carries. A request that is still out counts with its age: with a
   * growing queue the last answer is too good.
   */
  delayMs(): number | undefined {
    if (this.roundTrip === undefined) return undefined;
    return Math.max(this.roundTrip, this.pings.length ? Date.now() - this.pings[0] : 0);
  }

  private ping(): void {
    if (this.status !== 'connected') {
      this.pings = [];
      this.roundTrip = undefined;
      return;
    }
    const now = Date.now();
    this.pings = [...this.pings.filter((t) => now - t < 10_000), now];
    this.send('TIMESYNC', { tc1: 0n, ts1: BigInt(now) * 1_000_000n });
  }

  /**
   * ArduPilot sends HOME_POSITION when home is set, which may have happened before we
   * connected; ask for it (every 5 s) until we have it, once there is a GPS fix.
   */
  private maybeRequestHome(): void {
    const v = this.vehicle;
    if (!v || v.home || v.gps.fixType < 3 || this.status !== 'connected' || Date.now() - this.lastHomeRequest < 5000) return;
    this.lastHomeRequest = Date.now();
    void this.requestMessage('HOME_POSITION', 1500, { retries: 0 }).catch(() => undefined);
  }

  // ---- send path ----------------------------------------------------------------

  send<K extends MessageName>(name: K, data: Partial<MessageMap[K]>, opts: { droppable?: boolean } = {}): void {
    this.opts.send(this.serializer.encode(name, data), opts.droppable);
  }

  target() {
    return { target_system: this.vehicle?.sysid ?? 1, target_component: this.vehicle?.compid ?? 1 };
  }

  private sendHeartbeat(): void {
    this.send('HEARTBEAT', {
      type: MAV_TYPE.MAV_TYPE_GCS, autopilot: MAV_AUTOPILOT.MAV_AUTOPILOT_INVALID,
      base_mode: 0, custom_mode: 0, system_status: 0,
    });
  }

  requestStreams(rates = this.opts.streamRates ?? DEFAULT_RATES): void {
    for (const [stream, hz] of Object.entries(rates)) {
      this.send('REQUEST_DATA_STREAM', { ...this.target(), req_stream_id: Number(stream), req_message_rate: hz, start_stop: 1 });
    }
  }

  /**
   * COMMAND_LONG (or COMMAND_INT, see `frame`) with retries. Resolves with the MAV_RESULT (DENIED/FAILED are results,
   * not exceptions); rejects with CommandTimeoutError if no ACK ever arrives.
   * Commands with the same id run one after another, because COMMAND_ACK only carries the id.
   */
  command(command: MAV_CMD, params: number[] = [], opts: CommandOptions = {}): Promise<MAV_RESULT> {
    const prev = this.chains.get(command) ?? Promise.resolve();
    const replaces = !!opts.supersede && this.chains.has(command);
    if (replaces) this.generations.set(command, (this.generations.get(command) ?? 0) + 1);
    const generation = this.generations.get(command);
    const run = prev.catch(() => undefined).then(() => {
      if (opts.signal?.aborted || this.generations.get(command) !== generation) throw new CommandCancelledError(command);
      const unsure = replaces || (!!opts.supersede && Date.now() - (this.abandoned.get(command) ?? 0) < 5000);
      return this.commandNow(command, params, opts, unsure);
    });
    if (replaces) this.active.get(command)?.cancel();
    this.chains.set(command, run);
    void run.finally(() => {
      if (this.chains.get(command) === run) this.chains.delete(command);
    }).catch(() => undefined);
    return run;
  }

  private commandNow(command: MAV_CMD, params: number[], opts: CommandOptions, unsure = false): Promise<MAV_RESULT> {
    const timeoutMs = opts.timeoutMs ?? 1500;
    const retries = opts.retries ?? 3;
    this.ensureAckHandler();
    return new Promise<MAV_RESULT>((resolve, reject) => {
      let attempt = 0;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const started = Date.now();
      let answer: MAV_RESULT | undefined; // while an ACK may still be the replaced command's
      const cancel = () => {
        this.abandoned.set(command, Date.now());
        finish(() => reject(new CommandCancelledError(command)));
      };
      const finish = (settle: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', cancel);
        if (this.active.get(command) === entry) this.active.delete(command);
        settle();
      };
      const entry: Pending = {
        resolve: (r) => finish(() => resolve(r)),
        cancel,
        onAck: (result, progress) => {
          if (result === MAV_RESULT.MAV_RESULT_IN_PROGRESS) {
            opts.onProgress?.(progress);
            clearTimeout(timer);
            timer = setTimeout(sendOnce, Math.max(timeoutMs, 5000)); // long-running: wait, don't resend early
            return;
          }
          if (unsure) {
            answer = result; // keep sending until the vehicle's state settles it
            return;
          }
          finish(() => resolve(result));
        },
      };
      const sendOnce = () => {
        if (done) return;
        if (unsure && answer !== undefined && this.lastHeartbeat - started > 1000 && opts.supersede?.done()) {
          return finish(() => resolve(MAV_RESULT.MAV_RESULT_ACCEPTED));
        }
        if (attempt > retries && answer !== undefined) {
          const a = answer;
          return finish(() => resolve(a === MAV_RESULT.MAV_RESULT_ACCEPTED ? MAV_RESULT.MAV_RESULT_FAILED : a));
        }
        if (attempt > retries) {
          finish(() => reject(new CommandTimeoutError(command)));
          return;
        }
        const p = [...params, 0, 0, 0, 0, 0, 0, 0];
        const confirmation = attempt++;
        // Arm the retry timer before sending: the ACK may arrive synchronously (loopback).
        timer = setTimeout(sendOnce, timeoutMs);
        const common = { ...this.target(), command, param1: p[0], param2: p[1], param3: p[2], param4: p[3] };
        if (opts.frame !== undefined) this.send('COMMAND_INT', { ...common, frame: opts.frame, current: 0, autocontinue: 0, x: p[4], y: p[5], z: p[6] });
        else this.send('COMMAND_LONG', { ...common, confirmation, param5: p[4], param6: p[5], param7: p[6] });
      };
      this.active.set(command, entry);
      opts.signal?.addEventListener('abort', cancel);
      sendOnce();
    });
  }

  private ackOff?: () => void;
  private ensureAckHandler(): void {
    this.ackOff ??= this.on('COMMAND_ACK', (m) => {
      if (!this.isFromVehicle(m)) return;
      this.active.get(m.data.command)?.onAck(m.data.result, m.data.progress);
    });
  }

  /** MAV_CMD_REQUEST_MESSAGE, resolving with the requested message itself. */
  async requestMessage<K extends MessageName>(name: K, timeoutMs = 2000, opts?: CommandOptions): Promise<MavMessage<K>> {
    const reply = this.waitFor(name, timeoutMs);
    // If the command fails (lost ACK, refusal) nobody awaits `reply`: its later timeout must not
    // surface as an unhandled rejection. Attaching a handler doesn't stop the caller awaiting it.
    reply.catch(() => undefined);
    const result = await this.command(MAV_CMD.MAV_CMD_REQUEST_MESSAGE, [MESSAGE_IDS[name]], opts);
    if (result !== MAV_RESULT.MAV_RESULT_ACCEPTED) throw new Error(`Request for ${name} refused: ${MAV_RESULT[result]}`);
    return reply;
  }

  /** Arm or disarm. force=true bypasses pre-arm checks (magic value 21196, as in Mission Planner). */
  arm(arm: boolean, force = false, signal?: AbortSignal): Promise<MAV_RESULT> {
    // Never queue: a disarm must not wait for an unanswered arm
    return this.command(MAV_CMD.MAV_CMD_COMPONENT_ARM_DISARM, [arm ? 1 : 0, force ? 21196 : 0], { supersede: { done: () => this.vehicle?.armed === arm }, signal });
  }

  /**
   * Reboot into the bootloader for flashing (PREFLIGHT_REBOOT_SHUTDOWN param1 = 3). The
   * autopilot may reboot before its ACK gets out, so a missing ACK is not an error.
   */
  async rebootToBootloader(): Promise<void> {
    await this.command(MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [3], { retries: 0, timeoutMs: 700 }).catch(() => undefined);
  }

  /**
   * Reboot into the MCU's ROM bootloader (STM32 system memory DFU), to install a bootloader
   * or recover a board: REBOOT_SHUTDOWN_ACTION_REBOOT_TO_ROM_BOOTLOADER (6), then the
   * 42/24/71/99 sequence older ArduPilot used for the same thing (as Mission Planner does).
   * Firmware that knows the first has already rebooted, so neither is expected to ACK.
   */
  async rebootToRomBootloader(): Promise<void> {
    await this.command(MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [6], { retries: 0, timeoutMs: 500 }).catch(() => undefined);
    await this.command(MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [42, 24, 71, 99], { retries: 0, timeoutMs: 500 }).catch(() => undefined);
  }

  /** Ask the autopilot to run its pre-arm checks now; failures arrive as "PreArm:" STATUSTEXTs. */
  runPrearmChecks(): Promise<MAV_RESULT> {
    return this.command(MAV_CMD.MAV_CMD_RUN_PREARM_CHECKS, [], { retries: 1 });
  }

  /** Reboot the autopilot (MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, param1 = 1). Over USB the port goes away. */
  reboot(): Promise<MAV_RESULT> {
    return this.command(MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [1], { retries: 1 });
  }

  setMode(customMode: number, signal?: AbortSignal): Promise<MAV_RESULT> {
    return this.command(MAV_CMD.MAV_CMD_DO_SET_MODE, [MAV_MODE_FLAG.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, customMode], { supersede: { done: () => this.vehicle?.customMode === customMode }, signal });
  }
}
