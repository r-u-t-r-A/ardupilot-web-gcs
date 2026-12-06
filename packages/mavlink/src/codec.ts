import type { MessageMeta, WireType } from './types.ts';

const SIZE: Record<WireType, number> = {
  char: 1, int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2,
  int32_t: 4, uint32_t: 4, float: 4, int64_t: 8, uint64_t: 8, double: 8,
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function read(dv: DataView, type: WireType, o: number): number | bigint {
  switch (type) {
    case 'char': case 'uint8_t': return dv.getUint8(o);
    case 'int8_t': return dv.getInt8(o);
    case 'uint16_t': return dv.getUint16(o, true);
    case 'int16_t': return dv.getInt16(o, true);
    case 'uint32_t': return dv.getUint32(o, true);
    case 'int32_t': return dv.getInt32(o, true);
    case 'float': return dv.getFloat32(o, true);
    case 'double': return dv.getFloat64(o, true);
    case 'uint64_t': return dv.getBigUint64(o, true);
    case 'int64_t': return dv.getBigInt64(o, true);
  }
}

function write(dv: DataView, type: WireType, o: number, v: unknown): void {
  switch (type) {
    case 'char': case 'uint8_t': dv.setUint8(o, Number(v ?? 0)); break;
    case 'int8_t': dv.setInt8(o, Number(v ?? 0)); break;
    case 'uint16_t': dv.setUint16(o, Number(v ?? 0), true); break;
    case 'int16_t': dv.setInt16(o, Number(v ?? 0), true); break;
    case 'uint32_t': dv.setUint32(o, Number(v ?? 0), true); break;
    case 'int32_t': dv.setInt32(o, Number(v ?? 0), true); break;
    case 'float': dv.setFloat32(o, Number(v ?? 0), true); break;
    case 'double': dv.setFloat64(o, Number(v ?? 0), true); break;
    case 'uint64_t': dv.setBigUint64(o, BigInt((v as bigint | number | undefined) ?? 0), true); break;
    case 'int64_t': dv.setBigInt64(o, BigInt((v as bigint | number | undefined) ?? 0), true); break;
  }
}

/**
 * Decode a payload. Payloads shorter than the full length (v2 zero-truncation,
 * v1 frames without extensions, older senders) are zero-extended first.
 */
export function decodePayload(meta: MessageMeta, payload: Uint8Array): Record<string, unknown> {
  let buf = payload;
  if (buf.length < meta.length) {
    buf = new Uint8Array(meta.length);
    buf.set(payload.subarray(0, meta.length));
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, meta.length);
  const out: Record<string, unknown> = {};
  for (const [name, type, offset, n] of meta.fields) {
    if (n === 0) {
      out[name] = read(dv, type, offset);
    } else if (type === 'char') {
      const bytes = buf.subarray(offset, offset + n);
      const nul = bytes.indexOf(0);
      out[name] = decoder.decode(nul < 0 ? bytes : bytes.subarray(0, nul));
    } else if (type === 'uint8_t') {
      out[name] = buf.slice(offset, offset + n);
    } else {
      const arr = new Array(n);
      for (let i = 0; i < n; i++) arr[i] = read(dv, type, offset + i * SIZE[type]);
      out[name] = arr;
    }
  }
  return out;
}

/** Encode a full-length payload (including extensions). Missing fields encode as zero. */
export function encodePayload(meta: MessageMeta, data: Record<string, unknown>): Uint8Array {
  const buf = new Uint8Array(meta.length);
  const dv = new DataView(buf.buffer);
  for (const [name, type, offset, n] of meta.fields) {
    const v = data[name];
    if (n === 0) {
      write(dv, type, offset, v);
    } else if (type === 'char') {
      buf.set(encoder.encode(String(v ?? '')).subarray(0, n), offset);
    } else if (v != null) {
      const arr = v as ArrayLike<unknown>;
      for (let i = 0; i < Math.min(n, arr.length); i++) write(dv, type, offset + i * SIZE[type], arr[i]);
    }
  }
  return buf;
}
