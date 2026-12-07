import type { LogTypeInfo, SeriesRequest } from '../worker/dflog.worker.ts';

/**
 * Categorical series colours: the dataviz reference palette, validated (scripts/validate_palette.js)
 * against this app's dark card surface (#161d26) and the light one (#ffffff). Assigned in fixed
 * order per panel and kept by the series while it stays selected (colour follows the entity).
 */
export const SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const SERIES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const MAX_PER_PANEL = SERIES_DARK.length;

export interface PlotSeries extends SeriesRequest {
  key: string;
  label: string;
  unit: string;
  /** Panel: one per unit (no dual axes), or per message type when there is no unit. */
  panel: string;
  slot: number;
}

/** ArduPilot UNIT labels as people write them ("deglatitude" -> "°"). Grouping still uses the raw unit. */
const UNIT_LABELS: Record<string, string> = { deg: '°', deglatitude: '°', deglongitude: '°', degheading: '°', 'deg/s': '°/s', 'deg/s/s': '°/s²', degC: '°C', 'm/s/s': 'm/s²', 'rad/s/s': 'rad/s²', satellites: 'sats', 'centi-degrees': 'cdeg', 'Gauss': 'G' };
export const unitLabel = (u: string): string => UNIT_LABELS[u] ?? u;

export const seriesKey = (r: SeriesRequest) => `${r.type}${r.instance !== undefined ? `[${r.instance}]` : ''}.${r.field}`;

export function describe(types: LogTypeInfo[], r: SeriesRequest): Omit<PlotSeries, 'slot'> | undefined {
  const t = types.find((x) => x.name === r.type);
  const i = t?.columns.indexOf(r.field) ?? -1;
  if (!t || i < 0 || !t.numeric[i]) return undefined;
  const unit = t.units[i] ?? '';
  return { ...r, key: seriesKey(r), label: seriesKey(r), unit, panel: unit ? `unit:${unit}` : `type:${r.type}` };
}

/** Common checks, like the graphs people reach for first in Mission Planner's log browser. */
export const PRESETS: { key: string; series: SeriesRequest[] }[] = [
  { key: 'attitudeRoll', series: [{ type: 'ATT', field: 'DesRoll' }, { type: 'ATT', field: 'Roll' }] },
  { key: 'attitudePitch', series: [{ type: 'ATT', field: 'DesPitch' }, { type: 'ATT', field: 'Pitch' }] },
  { key: 'altitude', series: [{ type: 'CTUN', field: 'DAlt' }, { type: 'CTUN', field: 'Alt' }] },
  { key: 'vibration', series: [{ type: 'VIBE', field: 'VibeX', instance: 0 }, { type: 'VIBE', field: 'VibeY', instance: 0 }, { type: 'VIBE', field: 'VibeZ', instance: 0 }] },
  { key: 'battery', series: [{ type: 'BAT', field: 'Volt', instance: 0 }, { type: 'BAT', field: 'Curr', instance: 0 }] },
  { key: 'gps', series: [{ type: 'GPS', field: 'NSats', instance: 0 }, { type: 'GPS', field: 'HDop', instance: 0 }] },
  { key: 'motors', series: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ type: 'RCOU', field: `C${n}` })) },
];

/** A preset's series that exist in this log (instances dropped for types that have none). */
export function presetSeries(types: LogTypeInfo[], key: string): SeriesRequest[] {
  const p = PRESETS.find((x) => x.key === key);
  if (!p) return [];
  return p.series
    .map((r) => {
      const t = types.find((x) => x.name === r.type);
      if (!t) return undefined;
      return t.instances.length ? r : { type: r.type, field: r.field };
    })
    .filter((r): r is SeriesRequest => !!r && !!describe(types, r));
}
