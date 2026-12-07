/// <reference lib="webworker" />
/**
 * Parses DataFlash logs off the UI thread. The log stays here; the UI asks for summaries and
 * (decimated) series, which come back as transferred typed arrays.
 */
import { DataFlashLog, decimate, summarize, type LogSummary } from '@gcs/dflog';

export interface LogTypeInfo {
  name: string;
  count: number;
  columns: string[];
  units: string[];
  /** Plottable (numeric) columns. */
  numeric: boolean[];
  instanceField?: string;
  instances: number[];
}
export interface OpenResult {
  summary: LogSummary;
  types: LogTypeInfo[];
  bytes: number;
  skipped: number;
}
export interface SeriesRequest {
  type: string;
  field: string;
  instance?: number;
}
export type DflogRequest =
  | { id: number; t: 'open'; bytes: Uint8Array }
  | { id: number; t: 'series'; reqs: SeriesRequest[]; t0?: number; t1?: number; maxPoints: number };

let log: DataFlashLog | undefined;
const full = new Map<string, { t: Float64Array; v: Float64Array }>();
const key = (r: SeriesRequest) => `${r.type}.${r.field}#${r.instance ?? ''}`;

self.onmessage = (ev: MessageEvent<DflogRequest>) => {
  const m = ev.data;
  try {
    if (m.t === 'open') {
      log = new DataFlashLog(m.bytes);
      full.clear();
      const types: LogTypeInfo[] = log.types().filter((t) => t.name !== 'FMT' && t.name !== 'FMTU' && t.name !== 'UNIT' && t.name !== 'MULT').map(({ name, count, format }) => ({
        name,
        count,
        columns: format.columns,
        units: format.units ?? format.columns.map(() => ''),
        numeric: [...format.format].map((c, i) => !'nNZa'.includes(c) && format.columns[i] !== 'TimeUS' && format.columns[i] !== format.instanceField),
        instanceField: format.instanceField,
        instances: log!.instances(name),
      }));
      const value: OpenResult = { summary: summarize(log), types, bytes: m.bytes.length, skipped: log.skipped };
      self.postMessage({ id: m.id, ok: true, value });
    } else if (m.t === 'series') {
      if (!log) throw new Error('No log open');
      const out = m.reqs.map((r) => {
        let s = full.get(key(r));
        if (!s) full.set(key(r), (s = log!.series(r.type, r.field, r.instance)));
        return decimate(s, m.maxPoints, m.t0, m.t1);
      });
      self.postMessage({ id: m.id, ok: true, value: out }, out.flatMap((s) => [s.t.buffer, s.v.buffer]));
    }
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
