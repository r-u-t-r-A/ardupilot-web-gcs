import { Reassembler, transferToFrames, type CanFrame, type Transfer } from './frames.ts';
import {
  Health, MESSAGE_TYPES, Mode, NODE_STATUS, SERVICE_TYPES, decodePayload, encodePayload,
  type MessageType, type NodeStatus, type ServiceType,
} from './types.ts';

export class DroneCanTimeout extends Error {}

type MsgHandler = (value: unknown, t: Transfer) => void;
type ReqHandler = (value: unknown, t: Transfer) => unknown | undefined | Promise<unknown | undefined>;

export interface DroneCanNodeOptions {
  nodeId: number;
  /** Put a frame on the bus. */
  send(frame: CanFrame): void;
  /** Default priority for transfers this node starts (0 highest, 31 lowest). Mission Planner uses 30. */
  priority?: number;
  /** NodeStatus fields this node broadcasts (mode, health, vendor code). */
  status?: () => Partial<NodeStatus>;
}

/**
 * A DroneCAN node: frame I/O, transfer ids, request/response matching, message and service
 * handlers, and a 1 Hz NodeStatus. Used for the GCS itself and for simulated peripherals.
 */
export class DroneCanNode {
  readonly reassembler = new Reassembler((service, typeId) =>
    (service ? SERVICE_TYPES : MESSAGE_TYPES).find((t) => t.id === typeId)?.signature,
  );
  private transferIds = new Map<string, number>();
  private msgHandlers = new Map<number, Set<MsgHandler>>();
  private reqHandlers = new Map<number, ReqHandler>();
  private pending = new Map<string, (t: Transfer) => void>();
  private timer?: ReturnType<typeof setInterval>;
  private started = Date.now();

  constructor(private readonly opts: DroneCanNodeOptions) {}

  get nodeId(): number {
    return this.opts.nodeId;
  }

  start(): void {
    this.stop();
    this.started = Date.now();
    this.publishStatus();
    this.timer = setInterval(() => this.publishStatus(), 1000);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  /** Behave like a freshly booted node (uptime 0). */
  resetUptime(): void {
    this.started = Date.now();
  }

  private publishStatus(): void {
    this.broadcast(NODE_STATUS, {
      uptime_sec: Math.floor((Date.now() - this.started) / 1000),
      health: Health.OK, mode: Mode.OPERATIONAL, sub_mode: 0, vendor_specific_status_code: 0,
      ...this.opts.status?.(),
    });
  }

  private nextTid(key: string): number {
    const t = this.transferIds.get(key) ?? 0;
    this.transferIds.set(key, (t + 1) & 0x1f);
    return t;
  }

  private sendTransfer(t: Transfer, signature: bigint): void {
    for (const f of transferToFrames(t, signature)) this.opts.send(f);
  }

  broadcast<T>(type: MessageType<T>, value: T, priority = this.opts.priority ?? 30): void {
    this.sendTransfer(
      { priority, source: this.nodeId, service: false, request: false, typeId: type.id, transferId: this.nextTid(`m${type.id}`), payload: encodePayload(type.codec, value) },
      type.signature,
    );
  }

  /** Call a service on another node; resolves with its response. Retries on timeout. */
  async request<Req, Res>(dest: number, type: ServiceType<Req, Res>, value: Req, opts: { timeoutMs?: number; retries?: number } = {}): Promise<Res> {
    const payload = encodePayload(type.req, value);
    for (let attempt = 0; attempt <= (opts.retries ?? 2); attempt++) {
      const tid = this.nextTid(`s${type.id}:${dest}`);
      const key = `${dest}:${type.id}:${tid}`;
      const reply = new Promise<Transfer | undefined>((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(key);
          resolve(undefined);
        }, opts.timeoutMs ?? 500);
        this.pending.set(key, (t) => {
          clearTimeout(timer);
          this.pending.delete(key);
          resolve(t);
        });
      });
      this.sendTransfer({ priority: this.opts.priority ?? 30, source: this.nodeId, dest, service: true, request: true, typeId: type.id, transferId: tid, payload }, type.signature);
      const t = await reply;
      if (t) return decodePayload(type.res, t.payload);
    }
    throw new DroneCanTimeout(`node ${dest} did not answer ${type.name}`);
  }

  onMessage<T>(type: MessageType<T>, cb: (value: T, t: Transfer) => void): () => void {
    let set = this.msgHandlers.get(type.id);
    if (!set) this.msgHandlers.set(type.id, (set = new Set()));
    const h: MsgHandler = (v, t) => cb(v as T, t);
    set.add(h);
    return () => set!.delete(h);
  }

  /** Serve a service. Return undefined to stay silent (e.g. a request for a file we don't serve). */
  onRequest<Req, Res>(type: ServiceType<Req, Res>, handler: (value: Req, t: Transfer) => Res | undefined | Promise<Res | undefined>): () => void {
    this.reqHandlers.set(type.id, handler as ReqHandler);
    return () => this.reqHandlers.delete(type.id);
  }

  receiveFrame(frame: CanFrame): void {
    const t = this.reassembler.push(frame);
    if (t) void this.handle(t);
  }

  private async handle(t: Transfer): Promise<void> {
    if (!t.service) {
      const type = MESSAGE_TYPES.find((m) => m.id === t.typeId);
      const hs = this.msgHandlers.get(t.typeId);
      if (!type || !hs) return;
      let v: unknown;
      try {
        v = decodePayload(type.codec, t.payload);
      } catch {
        return; // malformed
      }
      for (const h of hs) h(v, t);
      return;
    }
    if (t.dest !== this.nodeId) return; // service traffic between other nodes
    if (!t.request) {
      this.pending.get(`${t.source}:${t.typeId}:${t.transferId}`)?.(t);
      return;
    }
    const type = SERVICE_TYPES.find((s) => s.id === t.typeId);
    const handler = this.reqHandlers.get(t.typeId);
    if (!type || !handler) return;
    let res: unknown;
    try {
      res = await handler(decodePayload(type.req, t.payload), t);
    } catch {
      return;
    }
    if (res === undefined) return;
    // A response reuses the request's transfer id and priority.
    this.sendTransfer(
      { priority: t.priority, source: this.nodeId, dest: t.source, service: true, request: false, typeId: t.typeId, transferId: t.transferId, payload: encodePayload(type.res, res) },
      type.signature,
    );
  }
}
