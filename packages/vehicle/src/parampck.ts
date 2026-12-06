import { MAV_PARAM_TYPE } from '@gcs/mavlink';

/**
 * ArduPilot packed parameter file (@PARAM/param.pck), as served over MAVFTP.
 * Port of Mission Planner's ExtLibs/ArduPilot/parampck.cs / pymavlink's param_ftp.py.
 *
 *   header: uint16 magic (0x671b, or 0x671c = with defaults), uint16 num_params, uint16 total_params
 *   per parameter:
 *     uint8 type:4 (1=INT8 2=INT16 3=INT32 4=FLOAT), flags:4 (bit0: a default value follows)
 *     uint8 common_len:4 (low nibble), name_len-1:4 (high nibble)
 *     name[name_len]      the part of the name not shared with the previous entry
 *     value               1, 2 or 4 bytes; then the default (same size) if flags bit0
 *   Zero bytes before an entry are padding (keeps values from straddling read packets).
 */
export const PCK_MAGIC = 0x671b;
export const PCK_MAGIC_WITH_DEFAULTS = 0x671c;

export interface PackedParam {
  name: string;
  value: number;
  type: MAV_PARAM_TYPE;
  /** Only present in files packed with defaults. */
  defaultValue?: number;
}

const PCK_TYPES: Record<number, { size: number; mav: MAV_PARAM_TYPE }> = {
  1: { size: 1, mav: MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT8 },
  2: { size: 2, mav: MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT16 },
  3: { size: 4, mav: MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT32 },
  4: { size: 4, mav: MAV_PARAM_TYPE.MAV_PARAM_TYPE_REAL32 },
};
const PCK_FROM_MAV = new Map<MAV_PARAM_TYPE, number>(Object.entries(PCK_TYPES).map(([k, v]) => [v.mav, Number(k)]));

function readValue(dv: DataView, pckType: number, o: number): number {
  switch (pckType) {
    case 1: return dv.getInt8(o);
    case 2: return dv.getInt16(o, true);
    case 3: return dv.getInt32(o, true);
    default: return dv.getFloat32(o, true);
  }
}

function writeValue(dv: DataView, pckType: number, o: number, v: number): void {
  switch (pckType) {
    case 1: dv.setInt8(o, v); break;
    case 2: dv.setInt16(o, v, true); break;
    case 3: dv.setInt32(o, v, true); break;
    default: dv.setFloat32(o, v, true);
  }
}

/** Returns null if the data is not a valid, complete param.pck file. */
export function unpackParams(data: Uint8Array): { params: PackedParam[]; total: number } | null {
  if (data.length < 6) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = dv.getUint16(0, true);
  const numParams = dv.getUint16(2, true);
  const total = dv.getUint16(4, true);
  if (magic !== PCK_MAGIC && magic !== PCK_MAGIC_WITH_DEFAULTS) return null;
  const withDefaults = magic === PCK_MAGIC_WITH_DEFAULTS;

  const params: PackedParam[] = [];
  let p = 6;
  let last = '';
  for (;;) {
    while (p < data.length && data[p] === 0) p++; // padding
    if (p >= data.length) break;
    if (p + 2 > data.length) return null;
    const typeByte = data[p++];
    const lenByte = data[p++];
    const pckType = typeByte & 0x0f;
    const flags = typeByte >> 4;
    const t = PCK_TYPES[pckType];
    if (!t) return null;
    const nameLen = (lenByte >> 4) + 1;
    const commonLen = lenByte & 0x0f;
    if (commonLen > last.length || p + nameLen + t.size > data.length) return null;
    let name = last.slice(0, commonLen);
    for (let i = 0; i < nameLen; i++) name += String.fromCharCode(data[p + i]);
    p += nameLen;
    last = name;
    const value = readValue(dv, pckType, p);
    p += t.size;
    const param: PackedParam = { name, value, type: t.mav };
    if (withDefaults) {
      if (flags & 1) {
        if (p + t.size > data.length) return null;
        param.defaultValue = readValue(dv, pckType, p);
        p += t.size;
      } else {
        param.defaultValue = value; // flag clear: value is the default
      }
    }
    params.push(param);
  }
  if (params.length !== numParams || params.length > total) return null;
  return { params, total };
}

export interface PackOptions {
  withDefaults?: boolean;
  /** Insert zero padding so no entry straddles a multiple of this many bytes (as ArduPilot does). */
  blockSize?: number;
  /** total_params in the header; defaults to the number of entries. */
  total?: number;
}

/** Encoder (used by the mock vehicle and tests; a GCS never needs to write this format). */
export function packParams(params: PackedParam[], opts: PackOptions = {}): Uint8Array {
  const out: number[] = [];
  const magic = opts.withDefaults ? PCK_MAGIC_WITH_DEFAULTS : PCK_MAGIC;
  const total = opts.total ?? params.length;
  out.push(magic & 0xff, magic >> 8, params.length & 0xff, params.length >> 8, total & 0xff, total >> 8);
  const scratch = new DataView(new ArrayBuffer(4));
  let last = '';
  for (const prm of params) {
    const pckType = PCK_FROM_MAV.get(prm.type) ?? 4;
    const size = PCK_TYPES[pckType].size;
    let common = 0;
    while (common < 15 && common < last.length && common < prm.name.length - 1 && last[common] === prm.name[common]) common++;
    const suffix = prm.name.slice(common);
    if (suffix.length < 1 || suffix.length > 16) throw new Error(`bad param name ${prm.name}`);
    const hasDefault = opts.withDefaults && prm.defaultValue !== undefined && prm.defaultValue !== prm.value;
    const entryLen = 2 + suffix.length + size * (hasDefault ? 2 : 1);
    if (opts.blockSize) {
      const offsetInBlock = out.length % opts.blockSize;
      if (offsetInBlock + entryLen > opts.blockSize) while (out.length % opts.blockSize) out.push(0);
    }
    out.push(pckType | (hasDefault ? 0x10 : 0), ((suffix.length - 1) << 4) | common);
    for (const ch of suffix) out.push(ch.charCodeAt(0));
    const values = hasDefault ? [prm.value, prm.defaultValue!] : [prm.value];
    for (const v of values) {
      writeValue(scratch, pckType, 0, v);
      for (let i = 0; i < size; i++) out.push(scratch.getUint8(i));
    }
    last = prm.name;
  }
  return Uint8Array.from(out);
}
