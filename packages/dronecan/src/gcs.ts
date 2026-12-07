import type { CanFrame } from './frames.ts';
import { DroneCanNode, DroneCanTimeout } from './node.ts';
import {
  BEGIN_FIRMWARE_UPDATE, EXECUTE_OPCODE, FILE_READ, FileError, GET_NODE_INFO, LOG_MESSAGE, Mode, NODE_STATUS, Opcode,
  PARAM_GETSET, RESTART_MAGIC, RESTART_NODE, UpdateError,
  type GetSetResponse, type NodeInfo, type NodeStatus, type NumericValue, type ParamValue,
} from './types.ts';

/** Mission Planner's GCS node id on the CAN bus. */
export const GCS_NODE_ID = 127;
/** Nodes that stop sending NodeStatus for this long are offline (DroneCAN OFFLINE_TIMEOUT_MS). */
const OFFLINE_MS = 3000;

export interface BusNode {
  id: number;
  status: NodeStatus;
  online: boolean;
  lastSeen: number;
  info?: NodeInfo;
  /** GetNodeInfo went unanswered (e.g. the autopilot's own node, which can't receive forwarded requests). */
  infoFailed?: boolean;
}

export interface CanParam {
  index: number;
  name: string;
  value: ParamValue;
  defaultValue: ParamValue;
  min: NumericValue;
  max: NumericValue;
}

export interface CanLog {
  time: number;
  node: number;
  level: number;
  source: string;
  text: string;
}

export interface UpdateProgress {
  node: number;
  state: 'starting' | 'transferring' | 'restarting' | 'done' | 'failed';
  served: number;
  size: number;
  error?: string;
}

export interface DroneCanGcsOptions {
  send(frame: CanFrame): void;
  onChange?(): void;
  nodeId?: number;
}

/**
 * The GCS side of the DroneCAN tool (Mission Planner's ConfigDroneCAN): discovers nodes,
 * reads their info, reads/writes/saves parameters, restarts nodes and updates their firmware
 * by serving the image over uavcan.protocol.file.Read.
 */
export class DroneCanGcs {
  readonly node: DroneCanNode;
  readonly nodes = new Map<number, BusNode>();
  readonly logs: CanLog[] = [];
  private timer?: ReturnType<typeof setInterval>;
  /** Files served to nodes, by path. */
  private files = new Map<string, Uint8Array>();
  private readListeners = new Set<(node: number, path: string, offset: number, served: number) => void>();

  constructor(private readonly opts: DroneCanGcsOptions) {
    this.node = new DroneCanNode({ nodeId: opts.nodeId ?? GCS_NODE_ID, send: opts.send });
    this.node.onMessage(NODE_STATUS, (s, t) => this.onStatus(t.source, s));
    this.node.onMessage(LOG_MESSAGE, (m, t) => {
      this.logs.push({ time: Date.now(), node: t.source, ...m });
      if (this.logs.length > 200) this.logs.shift();
      this.changed();
    });
    this.node.onRequest(FILE_READ, (req, t) => {
      const file = this.files.get(req.path);
      if (!file) return { error: FileError.NOT_FOUND, data: new Uint8Array(0) };
      const data = file.subarray(req.offset, req.offset + 256);
      for (const l of this.readListeners) l(t.source, req.path, req.offset, req.offset + data.length);
      return { error: FileError.OK, data };
    });
  }

  private changed() {
    this.opts.onChange?.();
  }

  start(): void {
    this.node.start();
    this.timer = setInterval(() => {
      let changed = false;
      for (const n of this.nodes.values()) {
        const online = Date.now() - n.lastSeen < OFFLINE_MS;
        if (online !== n.online) {
          n.online = online;
          changed = true;
        }
      }
      if (changed) this.changed();
    }, 500);
  }

  stop(): void {
    this.node.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  receiveFrame(frame: CanFrame): void {
    this.node.receiveFrame(frame);
  }

  private onStatus(id: number, status: NodeStatus): void {
    const prev = this.nodes.get(id);
    const restarted = !prev || status.uptime_sec < prev.status.uptime_sec || !prev.online;
    this.nodes.set(id, { id, status, online: true, lastSeen: Date.now(), info: prev?.info, infoFailed: prev?.infoFailed });
    // New node, or it rebooted (e.g. after an update): (re)read its identity and versions
    if (restarted) void this.refreshInfo(id);
    this.changed();
  }

  async refreshInfo(id: number): Promise<NodeInfo | undefined> {
    try {
      const info = await this.node.request(id, GET_NODE_INFO, {}, { timeoutMs: 1000, retries: 2 });
      const n = this.nodes.get(id);
      if (n) {
        n.info = info;
        n.infoFailed = false;
      }
      this.changed();
      return info;
    } catch {
      const n = this.nodes.get(id);
      if (n) n.infoFailed = true;
      this.changed();
      return undefined;
    }
  }

  /** All parameters of a node, by index (GetSet with an empty name ends the list). */
  async fetchParams(id: number, onProgress?: (count: number) => void): Promise<CanParam[]> {
    const out: CanParam[] = [];
    for (let index = 0; index < 8192; index++) {
      const r = await this.node.request(id, PARAM_GETSET, { index, value: { kind: 'empty' }, name: '' }, { timeoutMs: 500, retries: 3 });
      if (!r.name) break;
      out.push({ index, name: r.name, value: r.value, defaultValue: r.default_value, min: r.min_value, max: r.max_value });
      onProgress?.(out.length);
    }
    return out;
  }

  /** Set one parameter; resolves with what the node reports it now holds. */
  setParam(id: number, name: string, value: ParamValue): Promise<GetSetResponse> {
    return this.node.request(id, PARAM_GETSET, { index: 0, value, name }, { timeoutMs: 1000, retries: 2 });
  }

  /** Persist parameters to the node's flash (ExecuteOpcode SAVE). */
  async saveParams(id: number): Promise<boolean> {
    const r = await this.node.request(id, EXECUTE_OPCODE, { opcode: Opcode.SAVE, argument: 0n }, { timeoutMs: 2000, retries: 1 });
    return r.ok;
  }

  async restart(id: number): Promise<boolean> {
    try {
      return (await this.node.request(id, RESTART_NODE, { magic_number: RESTART_MAGIC }, { timeoutMs: 1000, retries: 1 })).ok;
    } catch (e) {
      if (e instanceof DroneCanTimeout) return true; // many nodes reboot before answering
      throw e;
    }
  }

  /**
   * Update a node's firmware (as Mission Planner's DroneCAN.Update): serve the image as
   * "fw.bin", ask the node to fetch it (BeginFirmwareUpdate), follow its file.Read offsets,
   * then wait for it to boot the new firmware.
   */
  async updateFirmware(id: number, image: Uint8Array, onProgress: (p: UpdateProgress) => void = () => undefined): Promise<void> {
    const path = 'fw.bin';
    this.files.set(path, image);
    const progress: UpdateProgress = { node: id, state: 'starting', served: 0, size: image.length };
    const report = () => onProgress({ ...progress });
    report();
    let lastRead = Date.now();
    let complete = false;
    const listener = (node: number, p: string, _offset: number, served: number) => {
      if (node !== id || p !== path) return;
      lastRead = Date.now();
      progress.state = 'transferring';
      progress.served = Math.max(progress.served, served);
      complete ||= served >= image.length;
      report();
    };
    this.readListeners.add(listener);
    try {
      const res = await this.node.request(id, BEGIN_FIRMWARE_UPDATE, { source_node_id: this.node.nodeId, path }, { timeoutMs: 1000, retries: 3 });
      if (res.error !== UpdateError.OK && res.error !== UpdateError.IN_PROGRESS) {
        throw new Error(`Node ${id} refused the update (${UpdateError[res.error] ?? res.error}${res.optional_error_message ? `: ${res.optional_error_message}` : ''})`);
      }
      // Transfer: the node pulls the file; give up if it stops asking for 20 s, or goes back
      // to normal operation without reading all of it (its bootloader gave up).
      while (!complete) {
        await new Promise((r) => setTimeout(r, 100));
        const n = this.nodes.get(id);
        const quiet = Date.now() - lastRead;
        if (progress.state === 'transferring' && n?.status.mode === Mode.OPERATIONAL && quiet > 1500) {
          throw new Error(`Node ${id} abandoned the update at ${progress.served} of ${image.length} bytes`);
        }
        if (quiet > 20_000) throw new Error(`Node ${id} stopped reading the firmware at ${progress.served} of ${image.length} bytes`);
      }
      // The node verifies and boots the new image; wait for it to report operational again
      progress.state = 'restarting';
      report();
      const deadline = Date.now() + 30_000;
      for (;;) {
        await new Promise((r) => setTimeout(r, 200));
        const n = this.nodes.get(id);
        if (n?.online && n.status.mode === Mode.OPERATIONAL && Date.now() - lastRead > 500) break;
        if (Date.now() > deadline) throw new Error(`Node ${id} did not come back after the update`);
      }
      await this.refreshInfo(id);
      progress.state = 'done';
      report();
    } catch (e) {
      progress.state = 'failed';
      progress.error = e instanceof Error ? e.message : String(e);
      report();
      throw e;
    } finally {
      this.readListeners.delete(listener);
    }
  }
}

/** Plain display string of a parameter value. */
export function formatCanValue(v: ParamValue | NumericValue): string {
  switch (v.kind) {
    case 'int': return v.value.toString();
    case 'real': return String(Number(v.value.toPrecision(7)));
    case 'bool': return v.value ? 'true' : 'false';
    case 'string': return v.value;
    default: return '';
  }
}
