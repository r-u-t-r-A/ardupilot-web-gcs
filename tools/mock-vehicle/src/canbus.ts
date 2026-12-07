import {
  BEGIN_FIRMWARE_UPDATE, DroneCanNode, EXECUTE_OPCODE, FILE_READ, GET_NODE_INFO, LOG_MESSAGE, Mode, PARAM_GETSET,
  RESTART_MAGIC, RESTART_NODE, UpdateError, type CanFrame, type NumericValue, type ParamValue,
} from '@gcs/dronecan';

export interface SimCanParam {
  name: string;
  value: ParamValue;
  default: ParamValue;
  min: NumericValue;
  max: NumericValue;
}

export interface SimPeripheralOptions {
  nodeId: number;
  name: string;
  params?: SimCanParam[];
  hw?: [number, number];
  sw?: [number, number];
  /** Abort the firmware transfer after this many bytes (to test failures). */
  failUpdateAt?: number;
}

export const p = (name: string, value: ParamValue, def: ParamValue = value, min: NumericValue = { kind: 'empty' }, max: NumericValue = { kind: 'empty' }): SimCanParam =>
  ({ name, value, default: def, min, max });

/**
 * A simulated DroneCAN peripheral behaving like an AP_Periph node: NodeStatus, GetNodeInfo,
 * parameters (GetSet / ExecuteOpcode SAVE), RestartNode, and firmware update by pulling the
 * image from the requester with uavcan.protocol.file.Read, then rebooting into it.
 */
export class SimCanPeripheral {
  readonly node: DroneCanNode;
  readonly params: SimCanParam[];
  saved: SimCanParam[];
  mode = Mode.OPERATIONAL;
  sw: [number, number];
  vcs = 0x0badc0de;
  imageCrc = 0n;
  /** Firmware image received by the last update. */
  received?: Uint8Array;

  constructor(private readonly bus: SimCanBus, private readonly opts: SimPeripheralOptions) {
    this.params = (opts.params ?? []).map((x) => ({ ...x }));
    this.saved = this.params.map((x) => ({ ...x }));
    this.sw = opts.sw ?? [1, 0];
    this.node = new DroneCanNode({ nodeId: opts.nodeId, send: (f) => bus.transmit(this, f), status: () => ({ mode: this.mode }) });

    this.node.onRequest(GET_NODE_INFO, () => ({
      status: { uptime_sec: 0, health: 0, mode: this.mode, sub_mode: 0, vendor_specific_status_code: 0 },
      software_version: { major: this.sw[0], minor: this.sw[1], optional_field_flags: 3, vcs_commit: this.vcs, image_crc: this.imageCrc },
      hardware_version: { major: opts.hw?.[0] ?? 1, minor: opts.hw?.[1] ?? 0, unique_id: Uint8Array.from({ length: 16 }, (_, i) => opts.nodeId + i), certificate_of_authenticity: new Uint8Array(0) },
      name: this.mode === Mode.SOFTWARE_UPDATE ? `${opts.name}-BL` : opts.name,
    }));
    this.node.onRequest(PARAM_GETSET, (req) => {
      const prm = req.name ? this.params.find((x) => x.name === req.name) : this.params[req.index];
      if (!prm) return { value: { kind: 'empty' }, default_value: { kind: 'empty' }, max_value: { kind: 'empty' }, min_value: { kind: 'empty' }, name: '' };
      if (req.value.kind !== 'empty') prm.value = coerce(prm, req.value);
      return { value: prm.value, default_value: prm.default, max_value: prm.max, min_value: prm.min, name: prm.name };
    });
    this.node.onRequest(EXECUTE_OPCODE, (req) => {
      if (req.opcode === 0) this.saved = this.params.map((x) => ({ ...x }));
      return { argument: 0n, ok: true };
    });
    this.node.onRequest(RESTART_NODE, (req) => {
      if (req.magic_number !== RESTART_MAGIC) return { ok: false };
      setTimeout(() => this.reboot(), 50);
      return { ok: true };
    });
    this.node.onRequest(BEGIN_FIRMWARE_UPDATE, (req, t) => {
      if (this.mode === Mode.SOFTWARE_UPDATE) return { error: UpdateError.IN_PROGRESS, optional_error_message: '' };
      const source = req.source_node_id || t.source;
      setTimeout(() => void this.pullFirmware(source, req.path), 20);
      return { error: UpdateError.OK, optional_error_message: '' };
    });
  }

  start() {
    this.node.start();
  }
  stop() {
    this.node.stop();
  }

  private reboot() {
    this.params.splice(0, this.params.length, ...this.saved.map((x) => ({ ...x }))); // unsaved changes are lost
    this.node.resetUptime();
  }

  /** What an AP_Periph bootloader does: read the file 256 bytes at a time from the source node. */
  private async pullFirmware(source: number, path: string) {
    this.mode = Mode.SOFTWARE_UPDATE;
    this.node.resetUptime();
    const chunks: Uint8Array[] = [];
    let offset = 0;
    try {
      for (;;) {
        if (this.opts.failUpdateAt !== undefined && offset >= this.opts.failUpdateAt) throw new Error('simulated failure');
        const r = await this.node.request(source, FILE_READ, { offset, path }, { timeoutMs: 300, retries: 5 });
        if (r.error !== 0) throw new Error(`file error ${r.error}`);
        chunks.push(r.data);
        offset += r.data.length;
        if (r.data.length < 256) break;
      }
    } catch (e) {
      this.node.broadcast(LOG_MESSAGE, { level: 3, source: 'BL', text: `update failed: ${e instanceof Error ? e.message : e}` });
      this.mode = Mode.OPERATIONAL; // back to the old firmware
      return;
    }
    const image = new Uint8Array(offset);
    let o = 0;
    for (const c of chunks) {
      image.set(c, o);
      o += c.length;
    }
    this.received = image;
    // "Boot" the new image: its identity changes
    this.imageCrc = BigInt(fnv32(image));
    this.vcs = fnv32(image.subarray(0, 64));
    this.sw = [this.sw[0], this.sw[1] + 1];
    this.mode = Mode.OPERATIONAL;
    this.node.resetUptime();
    this.node.broadcast(LOG_MESSAGE, { level: 1, source: 'BL', text: `updated to ${this.sw.join('.')}` });
  }

  receive(f: CanFrame) {
    this.node.receiveFrame(f);
  }
}

function coerce(prm: SimCanParam, v: ParamValue): ParamValue {
  const num = (x: number) => {
    const lo = prm.min.kind === 'empty' ? -Infinity : Number(prm.min.value);
    const hi = prm.max.kind === 'empty' ? Infinity : Number(prm.max.value);
    return Math.min(hi, Math.max(lo, x));
  };
  const n = v.kind === 'int' ? Number(v.value) : v.kind === 'real' || v.kind === 'bool' ? Number(v.value) : NaN;
  switch (prm.value.kind) {
    case 'int': return Number.isFinite(n) ? { kind: 'int', value: BigInt(Math.round(num(n))) } : prm.value;
    case 'real': return Number.isFinite(n) ? { kind: 'real', value: Math.fround(num(n)) } : prm.value;
    case 'bool': return Number.isFinite(n) ? { kind: 'bool', value: n ? 1 : 0 } : prm.value;
    case 'string': return v.kind === 'string' ? v : prm.value;
    default: return prm.value;
  }
}

const fnv32 = (b: Uint8Array) => {
  let h = 0x811c9dc5;
  for (const x of b) h = Math.imul(h ^ x, 0x01000193) >>> 0;
  return h;
};

/** A CAN bus: every frame reaches every other node, and the tap (the autopilot's MAVLink forwarding). */
export class SimCanBus {
  readonly peripherals: SimCanPeripheral[] = [];
  tap?: (f: CanFrame) => void;

  add(opts: SimPeripheralOptions): SimCanPeripheral {
    const n = new SimCanPeripheral(this, opts);
    this.peripherals.push(n);
    return n;
  }
  /** Frame sent by a node on the bus. */
  transmit(from: SimCanPeripheral | null, f: CanFrame) {
    for (const n of this.peripherals) if (n !== from) queueMicrotask(() => n.receive(f));
    if (from) this.tap?.(f);
  }
  start() {
    for (const n of this.peripherals) n.start();
  }
  stop() {
    for (const n of this.peripherals) n.stop();
  }
}

/** The bus an autopilot with a DroneCAN GPS and airspeed sensor would have (plus its own node 10). */
export function demoCanBus(): SimCanBus {
  const bus = new SimCanBus();
  bus.add({ nodeId: 10, name: 'org.ardupilot.mock_autopilot', sw: [4, 6], params: [] });
  bus.add({
    nodeId: 124, name: 'org.ardupilot.mock_gps', hw: [2, 1], sw: [1, 7],
    params: [
      p('CAN_NODE', { kind: 'int', value: 124n }, { kind: 'int', value: 0n }, { kind: 'int', value: 0n }, { kind: 'int', value: 127n }),
      p('CAN_BAUDRATE', { kind: 'int', value: 1000000n }),
      p('GPS_TYPE', { kind: 'int', value: 1n }, { kind: 'int', value: 1n }, { kind: 'int', value: 0n }, { kind: 'int', value: 26n }),
      p('GPS_RATE_MS', { kind: 'int', value: 200n }, { kind: 'int', value: 200n }, { kind: 'int', value: 50n }, { kind: 'int', value: 200n }),
      p('COMPASS_ENABLE', { kind: 'int', value: 1n }, { kind: 'int', value: 1n }, { kind: 'int', value: 0n }, { kind: 'int', value: 1n }),
      p('BARO_ENABLE', { kind: 'int', value: 1n }),
      p('LED_BRIGHTNESS', { kind: 'real', value: 0.5 }, { kind: 'real', value: 1 }, { kind: 'real', value: 0 }, { kind: 'real', value: 1 }),
      p('DEBUG', { kind: 'bool', value: 0 }),
    ],
  });
  bus.add({
    nodeId: 125, name: 'org.ardupilot.mock_airspeed', hw: [1, 0], sw: [1, 5],
    params: [
      p('CAN_NODE', { kind: 'int', value: 125n }),
      p('ARSPD_TYPE', { kind: 'int', value: 1n }),
      p('ARSPD_BUS', { kind: 'int', value: 1n }),
    ],
  });
  return bus;
}
