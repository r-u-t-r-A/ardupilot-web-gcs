import { transferCrc } from './crc.ts';

/**
 * DroneCAN CAN transport (UAVCAN v0 spec, chapter 4): 29-bit frame ids, tail bytes,
 * multi-frame transfers with a signature-seeded CRC. Classic CAN (8-byte frames) only.
 */
export interface CanFrame {
  /** 29-bit extended id */
  id: number;
  data: Uint8Array;
}

export interface TransferHeader {
  priority: number;
  source: number;
  /** Service transfers: destination node; messages: undefined. */
  dest?: number;
  service: boolean;
  /** Service transfers: request (true) or response (false). */
  request: boolean;
  typeId: number;
  transferId: number;
}

export interface Transfer extends TransferHeader {
  payload: Uint8Array;
}

const TAIL_START = 0x80;
const TAIL_END = 0x40;
const TAIL_TOGGLE = 0x20;

export function encodeId(h: Omit<TransferHeader, 'transferId'>): number {
  const prio = (h.priority & 0x1f) << 24;
  if (h.service) {
    return (prio | ((h.typeId & 0xff) << 16) | ((h.request ? 1 : 0) << 15) | (((h.dest ?? 0) & 0x7f) << 8) | 0x80 | (h.source & 0x7f)) >>> 0;
  }
  return (prio | ((h.typeId & 0xffff) << 8) | (h.source & 0x7f)) >>> 0;
}

export function decodeId(id: number): Omit<TransferHeader, 'transferId'> {
  const source = id & 0x7f;
  const service = (id & 0x80) !== 0;
  const priority = (id >>> 24) & 0x1f;
  if (service) {
    return { priority, source, service, dest: (id >>> 8) & 0x7f, request: ((id >>> 15) & 1) === 1, typeId: (id >>> 16) & 0xff };
  }
  // Anonymous messages (source 0) carry only the low 2 bits of the type id; this GCS ignores them.
  return { priority, source, service, request: false, typeId: source === 0 ? (id >>> 8) & 0x3 : (id >>> 8) & 0xffff };
}

/** Split a transfer into CAN frames. Multi-frame payloads are prefixed with the transfer CRC. */
export function transferToFrames(t: Transfer, signature: bigint): CanFrame[] {
  const id = encodeId(t);
  const tid = t.transferId & 0x1f;
  if (t.payload.length <= 7) {
    const data = new Uint8Array(t.payload.length + 1);
    data.set(t.payload);
    data[t.payload.length] = TAIL_START | TAIL_END | tid;
    return [{ id, data }];
  }
  const crc = transferCrc(signature, t.payload);
  const stream = new Uint8Array(t.payload.length + 2);
  stream[0] = crc & 0xff;
  stream[1] = crc >> 8;
  stream.set(t.payload, 2);
  const frames: CanFrame[] = [];
  let toggle = 0;
  for (let o = 0; o < stream.length; o += 7) {
    const chunk = stream.subarray(o, Math.min(o + 7, stream.length));
    const data = new Uint8Array(chunk.length + 1);
    data.set(chunk);
    const last = o + 7 >= stream.length;
    data[chunk.length] = (o === 0 ? TAIL_START : 0) | (last ? TAIL_END : 0) | (toggle ? TAIL_TOGGLE : 0) | tid;
    frames.push({ id, data });
    toggle ^= 1;
  }
  return frames;
}

interface Partial {
  buf: number[];
  crc: number;
  toggle: number;
  transferId: number;
  updated: number;
}

/**
 * Reassembles transfers from frames, keyed by source/destination/type/kind as libcanard does.
 * Needs the data type signature to verify multi-frame CRCs; unknown types are dropped.
 */
export class Reassembler {
  private partial = new Map<string, Partial>();
  readonly stats = { transfers: 0, crcErrors: 0, sequenceErrors: 0, unknownTypes: 0 };

  constructor(private readonly signatureOf: (service: boolean, typeId: number) => bigint | undefined) {}

  push(frame: CanFrame, now = Date.now()): Transfer | undefined {
    if (!frame.data.length) return;
    const h = decodeId(frame.id);
    if (h.source === 0) return; // anonymous (dynamic node id allocation): not handled here
    const tail = frame.data[frame.data.length - 1];
    const body = frame.data.subarray(0, frame.data.length - 1);
    const tid = tail & 0x1f;
    const start = (tail & TAIL_START) !== 0;
    const end = (tail & TAIL_END) !== 0;
    const toggle = (tail & TAIL_TOGGLE) ? 1 : 0;
    const key = `${h.source}:${h.dest ?? ''}:${h.service ? (h.request ? 'q' : 's') : 'm'}:${h.typeId}`;

    if (start && end) {
      this.partial.delete(key);
      this.stats.transfers++;
      return { ...h, transferId: tid, payload: body.slice() };
    }
    if (start) {
      if (body.length < 2) return;
      this.partial.set(key, { buf: Array.from(body.subarray(2)), crc: body[0] | (body[1] << 8), toggle: 1, transferId: tid, updated: now });
      return;
    }
    const p = this.partial.get(key);
    if (!p || p.transferId !== tid || p.toggle !== toggle || now - p.updated > 2000) {
      if (p) this.stats.sequenceErrors++;
      this.partial.delete(key);
      return;
    }
    p.buf.push(...body);
    p.toggle ^= 1;
    p.updated = now;
    if (!end) return;
    this.partial.delete(key);
    const sig = this.signatureOf(h.service, h.typeId);
    if (sig === undefined) {
      this.stats.unknownTypes++;
      return;
    }
    const payload = Uint8Array.from(p.buf);
    if (transferCrc(sig, payload) !== p.crc) {
      this.stats.crcErrors++;
      return;
    }
    this.stats.transfers++;
    return { ...h, transferId: tid, payload };
  }
}
