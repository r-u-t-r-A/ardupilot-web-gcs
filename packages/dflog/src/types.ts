/**
 * DataFlash field types: format character -> size and decoder. The scaled types (c, C, e, E, L)
 * are decoded the way pymavlink's DFReader and Mission Planner's BinaryLog do: c/C/e/E / 100,
 * L * 1e-7 (degrees).
 */
export type FieldValue = number | string | number[];
type Reader = (dv: DataView, o: number) => FieldValue;

const text = (dv: DataView, o: number, n: number): string => {
  let s = '';
  for (let i = 0; i < n; i++) {
    const c = dv.getUint8(o + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
};

/** IEEE 754 half precision ('g'). */
export function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

export const FIELD_TYPES: Record<string, [number, Reader]> = {
  a: [64, (dv, o) => Array.from({ length: 32 }, (_, i) => dv.getInt16(o + i * 2, true))],
  b: [1, (dv, o) => dv.getInt8(o)],
  B: [1, (dv, o) => dv.getUint8(o)],
  M: [1, (dv, o) => dv.getUint8(o)],
  h: [2, (dv, o) => dv.getInt16(o, true)],
  H: [2, (dv, o) => dv.getUint16(o, true)],
  g: [2, (dv, o) => halfToFloat(dv.getUint16(o, true))],
  c: [2, (dv, o) => dv.getInt16(o, true) / 100],
  C: [2, (dv, o) => dv.getUint16(o, true) / 100],
  i: [4, (dv, o) => dv.getInt32(o, true)],
  I: [4, (dv, o) => dv.getUint32(o, true)],
  f: [4, (dv, o) => dv.getFloat32(o, true)],
  e: [4, (dv, o) => dv.getInt32(o, true) / 100],
  E: [4, (dv, o) => dv.getUint32(o, true) / 100],
  L: [4, (dv, o) => dv.getInt32(o, true) * 1e-7],
  n: [4, (dv, o) => text(dv, o, 4)],
  N: [16, (dv, o) => text(dv, o, 16)],
  Z: [64, (dv, o) => text(dv, o, 64)],
  q: [8, (dv, o) => Number(dv.getBigInt64(o, true))],
  Q: [8, (dv, o) => Number(dv.getBigUint64(o, true))],
  d: [8, (dv, o) => dv.getFloat64(o, true)],
};

/** Fast numeric reader for plotting (no strings/arrays). */
export function numericReader(c: string): ((dv: DataView, o: number) => number) | undefined {
  const t = FIELD_TYPES[c];
  if (!t || 'nNZa'.includes(c)) return undefined;
  return t[1] as (dv: DataView, o: number) => number;
}
