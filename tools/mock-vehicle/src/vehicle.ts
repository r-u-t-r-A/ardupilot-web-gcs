import {
  COPTER_MODE, MAV_AUTOPILOT, MAV_CMD, MAV_MODE_FLAG, MAV_RESULT, MAV_SEVERITY, MAV_STATE, MAV_TYPE,
  MESSAGE_IDS, MavlinkParser, MavlinkSerializer, type MessageMap, type MessageName,
} from '@gcs/mavlink';

export interface SimVehicleOptions {
  send(bytes: Uint8Array): void;
  sysid?: number;
  /** Ignore this many COMMAND_LONGs before answering (exercises GCS retries). */
  dropCommands?: number;
  /** Refuse to arm (simulates a failed pre-arm check). */
  prearmFail?: boolean;
}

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
  private timers: ReturnType<typeof setInterval>[] = [];
  private t0 = Date.now();
  private dropCommands: number;

  constructor(private readonly opts: SimVehicleOptions) {
    this.serializer = new MavlinkSerializer(opts.sysid ?? 1, 1);
    this.dropCommands = opts.dropCommands ?? 0;
  }

  start(): void {
    this.timers.push(setInterval(() => this.heartbeat(), 1000));
    this.timers.push(setInterval(() => this.streaming && this.fast(), 100));
    this.timers.push(setInterval(() => this.streaming && this.slow(), 500));
    this.heartbeat();
    this.banner();
  }

  private lastBanner = 0;
  /** Boot banner. Re-sent when a GCS starts requesting streams, so late-attaching GCSes see it. */
  private banner(): void {
    if (Date.now() - this.lastBanner < 2000) return;
    this.lastBanner = Date.now();
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'ArduCopter V4.6.0 (mock)');
    this.statustext(MAV_SEVERITY.MAV_SEVERITY_INFO, 'Frame: QUAD/X');
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  send<K extends MessageName>(name: K, data: Partial<MessageMap[K]>): void {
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
      if (m.name === 'COMMAND_LONG') this.onCommand(m.data);
    }
  }

  private ack(command: number, result: MAV_RESULT): void {
    this.send('COMMAND_ACK', { command, result, target_system: 255, target_component: 190 });
  }

  private onCommand(c: MessageMap['COMMAND_LONG']): void {
    if (this.dropCommands > 0) {
      this.dropCommands--;
      return;
    }
    switch (c.command) {
      case MAV_CMD.MAV_CMD_COMPONENT_ARM_DISARM:
        if (c.param1 === 1 && this.opts.prearmFail && c.param2 !== 21196) {
          this.statustext(MAV_SEVERITY.MAV_SEVERITY_CRITICAL, 'PreArm: Accels not calibrated');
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
      case MAV_CMD.MAV_CMD_REQUEST_MESSAGE:
        if (c.param1 !== MESSAGE_IDS.AUTOPILOT_VERSION) {
          this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
          return;
        }
        this.ack(c.command, MAV_RESULT.MAV_RESULT_ACCEPTED);
        this.send('AUTOPILOT_VERSION', {
          flight_sw_version: (4 << 24) | (6 << 16) | (0 << 8) | 255,
          flight_custom_version: new TextEncoder().encode('abcdef12'),
          board_version: 140 << 16,
          vendor_id: 0x1209,
          product_id: 0x5741,
          capabilities: 0xfbefn,
        });
        return;
      default:
        this.ack(c.command, MAV_RESULT.MAV_RESULT_UNSUPPORTED);
    }
  }

  private heartbeat(): void {
    this.send('HEARTBEAT', {
      type: MAV_TYPE.MAV_TYPE_QUADROTOR,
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
      roll: 0.25 * Math.sin(t), pitch: 0.15 * Math.sin(t * 0.7), yaw: ((t * 0.3) % (2 * Math.PI)) - Math.PI,
    });
  }

  private slow(): void {
    const t = (Date.now() - this.t0) / 1000;
    const lat = -35.363261 + 0.0002 * Math.sin(t / 10);
    const lon = 149.16523 + 0.0002 * Math.cos(t / 10);
    this.send('GLOBAL_POSITION_INT', {
      time_boot_ms: Math.round(t * 1000), lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7),
      alt: 584_000, relative_alt: 0, hdg: Math.round(((t * 17) % 360) * 100),
    });
    this.send('GPS_RAW_INT', { fix_type: 3, satellites_visible: 14, eph: 80, lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7) });
    this.send('VFR_HUD', { airspeed: 0, groundspeed: 0, alt: 584, climb: 0, throttle: this.armed ? 35 : 0, heading: Math.round((t * 17) % 360) });
    this.send('SYS_STATUS', {
      voltage_battery: 12_480 - Math.round(t), current_battery: this.armed ? 850 : 40, battery_remaining: 87,
      onboard_control_sensors_present: 0x3020fc0f, onboard_control_sensors_enabled: 0x3020fc0f, onboard_control_sensors_health: 0x3020fc0f,
    });
  }
}
