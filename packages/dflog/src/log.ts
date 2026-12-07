import { FIELD_TYPES, numericReader, type FieldValue } from './types.ts';

/**
 * ArduPilot DataFlash (.bin) log reader: every message is 0xA3 0x95 <type> then the fields
 * its FMT message describes. Reading is two-pass: an index of message offsets per type is
 * built once (fast, no decoding), then fields are decoded on demand: a whole series for a
 * plot, or single records for tables.
 *
 * Reference: pymavlink DFReader.py and Mission Planner's DFLogBuffer/BinaryLog.
 */
export interface LogFormat {
  type: number;
  name: string;
  /** Message length including the 3-byte header. */
  length: number;
  format: string;
  columns: string[];
  /** Byte offset of each column within the message. */
  offsets: number[];
  /** Unit labels per column (from FMTU + UNIT), e.g. "m", "deg", "V". */
  units?: string[];
  /** Column that tells instances apart (marked '#' in FMTU), e.g. "I" for IMU, "Inst" for BAT. */
  instanceField?: string;
}

export interface Series {
  t: Float64Array;
  v: Float64Array;
}

const HEAD1 = 0xa3;
const HEAD2 = 0x95;
const FMT_TYPE = 0x80;
const FMT_FORMAT: LogFormat = { type: FMT_TYPE, name: 'FMT', length: 89, format: 'BBnNZ', columns: ['Type', 'Length', 'Name', 'Format', 'Columns'], offsets: [3, 4, 5, 9, 25] };

class OffsetList {
  data = new Uint32Array(64);
  count = 0;
  push(o: number) {
    if (this.count === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.count++] = o;
  }
}

export class DataFlashLog {
  readonly formats = new Map<number, LogFormat>();
  readonly byName = new Map<string, LogFormat>();
  private readonly index = new Map<number, OffsetList>();
  private readonly dv: DataView;
  /** Bytes skipped while resynchronising (corruption, truncated writes). */
  skipped = 0;

  constructor(readonly data: Uint8Array) {
    this.dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.register(FMT_FORMAT);
    this.scan();
    this.applyUnits();
  }

  private register(f: LogFormat) {
    this.formats.set(f.type, f);
    this.byName.set(f.name, f);
  }

  private scan() {
    const d = this.data;
    const len = d.length;
    let i = 0;
    while (i + 3 <= len) {
      if (d[i] !== HEAD1 || d[i + 1] !== HEAD2) {
        i++;
        this.skipped++;
        continue;
      }
      const f = this.formats.get(d[i + 2]);
      if (!f) {
        i++;
        this.skipped++;
        continue;
      }
      if (i + f.length > len) break; // truncated last message
      if (f.type === FMT_TYPE) this.defineFormat(i);
      let list = this.index.get(f.type);
      if (!list) this.index.set(f.type, (list = new OffsetList()));
      list.push(i);
      i += f.length;
    }
  }

  private defineFormat(o: number) {
    const r = this.decodeAt(FMT_FORMAT, o);
    const format = String(r.Format);
    const columns = String(r.Columns).split(',');
    const offsets: number[] = [];
    let at = 3;
    for (const c of format) {
      offsets.push(at);
      const t = FIELD_TYPES[c];
      if (!t) return; // unknown type character: skip this definition
      at += t[0];
    }
    const type = Number(r.Type);
    const length = Number(r.Length);
    if (type === FMT_TYPE || at !== length || columns.length !== format.length) return;
    this.register({ type, name: String(r.Name), length, format, columns, offsets });
  }

  /** FMTU gives each column a unit id and marks the instance column with '#'; UNIT maps ids to labels. */
  private applyUnits() {
    const units = new Map<string, string>();
    for (const u of this.records('UNIT')) units.set(String.fromCharCode(Number(u.Id)), String(u.Label));
    for (const fu of this.records('FMTU')) {
      const f = this.formats.get(Number(fu.FmtType));
      if (!f) continue;
      const ids = String(fu.UnitIds);
      f.units = f.columns.map((_, i) => (ids[i] && ids[i] !== '-' && ids[i] !== '#' ? units.get(ids[i]) ?? '' : ''));
      const inst = ids.indexOf('#');
      if (inst >= 0) f.instanceField = f.columns[inst];
    }
  }

  private decodeAt(f: LogFormat, o: number): Record<string, FieldValue> {
    const r: Record<string, FieldValue> = {};
    for (let k = 0; k < f.columns.length; k++) r[f.columns[k]] = FIELD_TYPES[f.format[k]][1](this.dv, o + f.offsets[k]);
    return r;
  }

  /** Message types present, with counts. */
  types(): { name: string; count: number; format: LogFormat }[] {
    return [...this.index.entries()].map(([type, list]) => ({ name: this.formats.get(type)!.name, count: list.count, format: this.formats.get(type)! })).sort((a, b) => a.name.localeCompare(b.name));
  }

  count(name: string): number {
    const f = this.byName.get(name);
    return f ? this.index.get(f.type)?.count ?? 0 : 0;
  }

  /** Decode records of one type (all, or a range). */
  *records(name: string, from = 0, to = Infinity): Generator<Record<string, FieldValue>> {
    const f = this.byName.get(name);
    const list = f && this.index.get(f.type);
    if (!f || !list) return;
    for (let i = from; i < Math.min(to, list.count); i++) yield this.decodeAt(f, list.data[i]);
  }

  record(name: string, i: number): Record<string, FieldValue> | undefined {
    return this.records(name, i, i + 1).next().value ?? undefined;
  }

  /** Distinct values of the type's instance column (e.g. [0, 1] for two GPS). */
  instances(name: string): number[] {
    const f = this.byName.get(name);
    if (!f?.instanceField) return [];
    const k = f.columns.indexOf(f.instanceField);
    const read = numericReader(f.format[k]);
    const list = this.index.get(f.type);
    if (!read || !list) return [];
    const seen = new Set<number>();
    for (let i = 0; i < list.count; i++) seen.add(read(this.dv, list.data[i] + f.offsets[k]));
    return [...seen].sort((a, b) => a - b);
  }

  /**
   * One numeric field over time (seconds since boot, from TimeUS), optionally for one instance.
   * Messages without TimeUS are numbered instead.
   */
  series(name: string, field: string, instance?: number): Series {
    const f = this.byName.get(name);
    const list = f && this.index.get(f.type);
    const k = f ? f.columns.indexOf(field) : -1;
    const read = k >= 0 ? numericReader(f!.format[k]) : undefined;
    if (!f || !list || !read) return { t: new Float64Array(0), v: new Float64Array(0) };
    const tk = f.columns.indexOf('TimeUS');
    const readT = tk >= 0 ? numericReader(f.format[tk]) : undefined;
    const ik = instance !== undefined && f.instanceField ? f.columns.indexOf(f.instanceField) : -1;
    const readI = ik >= 0 ? numericReader(f.format[ik]) : undefined;
    const t = new Float64Array(list.count);
    const v = new Float64Array(list.count);
    let n = 0;
    for (let i = 0; i < list.count; i++) {
      const o = list.data[i];
      if (readI && readI(this.dv, o + f.offsets[ik]) !== instance) continue;
      t[n] = readT ? readT(this.dv, o + f.offsets[tk]) / 1e6 : i;
      v[n] = read(this.dv, o + f.offsets[k]);
      n++;
    }
    return { t: t.slice(0, n), v: v.slice(0, n) };
  }
}

/**
 * Min/max decimation: keeps each bucket's lowest and highest point (in time order), so spikes
 * survive zooming out. Returns the input when it is already small enough.
 */
export function decimate(s: Series, maxPoints: number, t0 = -Infinity, t1 = Infinity): Series {
  let a = 0;
  let b = s.t.length;
  if (t0 > -Infinity) while (a < b && s.t[a] < t0) a++;
  if (t1 < Infinity) while (b > a && s.t[b - 1] > t1) b--;
  // keep one point either side of the window so lines reach the edges
  a = Math.max(0, a - 1);
  b = Math.min(s.t.length, b + 1);
  const n = b - a;
  if (n <= maxPoints) return { t: s.t.slice(a, b), v: s.v.slice(a, b) };
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const t = new Float64Array(buckets * 2);
  const v = new Float64Array(buckets * 2);
  let k = 0;
  for (let bi = 0; bi < buckets; bi++) {
    const from = a + Math.floor((bi * n) / buckets);
    const to = a + Math.floor(((bi + 1) * n) / buckets);
    if (to <= from) continue;
    let lo = from;
    let hi = from;
    for (let i = from + 1; i < to; i++) {
      if (s.v[i] < s.v[lo]) lo = i;
      if (s.v[i] > s.v[hi]) hi = i;
    }
    const [p, q] = lo <= hi ? [lo, hi] : [hi, lo];
    t[k] = s.t[p];
    v[k++] = s.v[p];
    if (q !== p) {
      t[k] = s.t[q];
      v[k++] = s.v[q];
    }
  }
  return { t: t.slice(0, k), v: v.slice(0, k) };
}
