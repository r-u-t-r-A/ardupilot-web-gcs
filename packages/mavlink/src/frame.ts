import { x25crc, x25crcByte } from './crc.ts';
import { decodePayload, encodePayload } from './codec.ts';
import { MESSAGES, MESSAGE_IDS, type MessageMap, type MessageName } from './generated/messages.ts';

export const STX_V1 = 0xfe;
export const STX_V2 = 0xfd;
const IFLAG_SIGNED = 0x01;
const SIGNATURE_LEN = 13;

export interface MavMessage<K extends MessageName = MessageName> {
  name: K;
  msgid: number;
  sysid: number;
  compid: number;
  seq: number;
  version: 1 | 2;
  signed: boolean;
  data: MessageMap[K];
}

/** Discriminated union over every known message: `switch (msg.name)` narrows `msg.data`. */
export type AnyMavMessage = { [K in MessageName]: MavMessage<K> }[MessageName];

export interface ParserStats {
  messages: number;
  crcErrors: number;
  unknownIds: number;
  droppedBytes: number;
}

/**
 * Streaming MAVLink v1/v2 parser. Feed arbitrary chunks; complete, CRC-valid messages
 * are returned. On a bad CRC or unknown msgid the parser skips one byte and resyncs on
 * the next start marker, so a corrupt frame never swallows the good frame after it.
 *
 * Message signing: signed frames are accepted (signature skipped) but not verified yet.
 */
export class MavlinkParser {
  readonly stats: ParserStats = { messages: 0, crcErrors: 0, unknownIds: 0, droppedBytes: 0 };
  private buf = new Uint8Array(4096);
  private start = 0;
  private end = 0;

  push(chunk: Uint8Array): AnyMavMessage[] {
    this.append(chunk);
    const out: AnyMavMessage[] = [];
    const b = this.buf;

    while (this.start < this.end) {
      const stx = b[this.start];
      if (stx !== STX_V1 && stx !== STX_V2) {
        this.start++;
        this.stats.droppedBytes++;
        continue;
      }
      const avail = this.end - this.start;
      const v2 = stx === STX_V2;
      const headerLen = v2 ? 10 : 6;
      if (avail < headerLen) break;

      const s = this.start;
      const len = b[s + 1];
      const iflags = v2 ? b[s + 2] : 0;
      const signed = (iflags & IFLAG_SIGNED) !== 0;
      const frameLen = headerLen + len + 2 + (signed ? SIGNATURE_LEN : 0);
      if (avail < frameLen) break;

      const msgid = v2 ? b[s + 7] | (b[s + 8] << 8) | (b[s + 9] << 16) : b[s + 5];
      const meta = MESSAGES[msgid];
      if (!meta) {
        this.stats.unknownIds++;
        this.start++;
        continue;
      }
      let crc = x25crc(b, 0xffff, s + 1, s + headerLen + len);
      crc = x25crcByte(meta.crcExtra, crc);
      const crcOff = s + headerLen + len;
      if ((b[crcOff] | (b[crcOff + 1] << 8)) !== crc) {
        this.stats.crcErrors++;
        this.start++;
        continue;
      }

      const payload = b.subarray(s + headerLen, s + headerLen + len);
      out.push({
        name: meta.name,
        msgid,
        sysid: v2 ? b[s + 5] : b[s + 3],
        compid: v2 ? b[s + 6] : b[s + 4],
        seq: v2 ? b[s + 4] : b[s + 2],
        version: v2 ? 2 : 1,
        signed,
        data: decodePayload(meta, payload),
      } as unknown as AnyMavMessage);
      this.stats.messages++;
      this.start += frameLen;
    }
    return out;
  }

  reset(): void {
    this.start = this.end = 0;
  }

  private append(chunk: Uint8Array): void {
    if (this.start === this.end) this.start = this.end = 0;
    if (this.end + chunk.length > this.buf.length) {
      const pending = this.end - this.start;
      const need = pending + chunk.length;
      if (need > this.buf.length) {
        const nb = new Uint8Array(Math.max(need, this.buf.length * 2));
        nb.set(this.buf.subarray(this.start, this.end));
        this.buf = nb;
      } else {
        this.buf.copyWithin(0, this.start, this.end);
      }
      this.start = 0;
      this.end = pending;
    }
    this.buf.set(chunk, this.end);
    this.end += chunk.length;
  }
}

export interface EncodeOptions {
  version?: 1 | 2;
}

/** Builds outgoing frames with this GCS's own system/component id and sequence counter. */
export class MavlinkSerializer {
  private seq = 0;

  /** Defaults match Mission Planner: sysid 255, MAV_COMP_ID_MISSIONPLANNER (190). */
  constructor(
    public sysid = 255,
    public compid = 190,
  ) {}

  encode<K extends MessageName>(name: K, data: Partial<MessageMap[K]>, opts: EncodeOptions = {}): Uint8Array {
    const meta = MESSAGES[MESSAGE_IDS[name]];
    const fields = data as Record<string, unknown>;
    if (name === 'HEARTBEAT' && fields.mavlink_version === undefined) {
      fields.mavlink_version = 3;
    }
    const full = encodePayload(meta, fields);
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0xff;

    if (opts.version === 1) {
      if (meta.id > 255) throw new Error(`${name} (id ${meta.id}) cannot be sent as MAVLink v1`);
      const len = meta.baseLength;
      const f = new Uint8Array(6 + len + 2);
      f.set([STX_V1, len, seq, this.sysid, this.compid, meta.id]);
      f.set(full.subarray(0, len), 6);
      const crc = x25crcByte(meta.crcExtra, x25crc(f, 0xffff, 1, 6 + len));
      f[6 + len] = crc & 0xff;
      f[7 + len] = crc >> 8;
      return f;
    }

    // MAVLink 2: trailing zero bytes are truncated (but at least one byte is sent).
    let len = full.length;
    while (len > 1 && full[len - 1] === 0) len--;
    const f = new Uint8Array(10 + len + 2);
    f.set([STX_V2, len, 0, 0, seq, this.sysid, this.compid, meta.id & 0xff, (meta.id >> 8) & 0xff, meta.id >> 16]);
    f.set(full.subarray(0, len), 10);
    const crc = x25crcByte(meta.crcExtra, x25crc(f, 0xffff, 1, 10 + len));
    f[10 + len] = crc & 0xff;
    f[11 + len] = crc >> 8;
    return f;
  }
}
