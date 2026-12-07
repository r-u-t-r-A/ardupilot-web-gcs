import { MAV_CMD, MAV_RESULT } from '@gcs/mavlink';
import type { GcsLink } from './link.ts';

export interface RawCanFrame {
  /** 29-bit extended id */
  id: number;
  data: Uint8Array;
}

const DLC_TO_LEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
const EXTENDED = 0x80000000;

/**
 * CAN bus access through the autopilot (ArduPilot 4.1+): MAV_CMD_CAN_FORWARD makes it relay
 * a CAN bus as CAN_FRAME messages, and transmit CAN_FRAMEs we send. Forwarding stops after
 * 5 s without a new CAN_FORWARD, so it is repeated every second (as Mission Planner does).
 */
export class CanForwarder {
  bus = 0;
  frames = 0;
  private timer?: ReturnType<typeof setInterval>;
  private offs: (() => void)[] = [];

  constructor(
    private readonly link: GcsLink,
    private readonly onFrame: (f: RawCanFrame) => void,
  ) {}

  /** Start relaying CAN bus 1 or 2. Resolves with the autopilot's answer to the first request. */
  async start(bus: number): Promise<MAV_RESULT> {
    this.stop(false);
    const r = await this.link.command(MAV_CMD.MAV_CMD_CAN_FORWARD, [bus], { retries: 2 }).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
    if (r !== MAV_RESULT.MAV_RESULT_ACCEPTED) return r;
    this.bus = bus;
    this.timer = setInterval(() => void this.link.command(MAV_CMD.MAV_CMD_CAN_FORWARD, [bus], { retries: 0 }).catch(() => undefined), 1000);
    const rx = (m: { sysid: number; compid: number; data: { bus: number; len: number; id: number; data: Uint8Array } }, fd: boolean) => {
      if (!this.link.isFromVehicle(m) || m.data.bus !== this.bus - 1) return;
      if (!(m.data.id & EXTENDED)) return; // DroneCAN uses 29-bit ids only
      const len = fd ? DLC_TO_LEN[m.data.len] ?? 0 : Math.min(8, m.data.len);
      this.frames++;
      this.onFrame({ id: (m.data.id & 0x1fffffff) >>> 0, data: m.data.data.slice(0, len) });
    };
    this.offs = [this.link.on('CAN_FRAME', (m) => rx(m, false)), this.link.on('CANFD_FRAME', (m) => rx(m, true))];
    return r;
  }

  stop(tell = true): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.offs.forEach((f) => f());
    this.offs = [];
    if (tell && this.bus) void this.link.command(MAV_CMD.MAV_CMD_CAN_FORWARD, [0], { retries: 0 }).catch(() => undefined);
    this.bus = 0;
  }

  send(f: RawCanFrame): void {
    if (!this.bus) return;
    const data = new Uint8Array(8);
    data.set(f.data.subarray(0, 8));
    this.link.send('CAN_FRAME', { ...this.link.target(), bus: this.bus - 1, len: f.data.length, id: (f.id | EXTENDED) >>> 0, data });
  }
}
