import { isIntegerType, storedValue, type Param } from './params.ts';

/**
 * Parameters that describe this particular airframe/boot rather than its configuration;
 * never loaded from a file (same list as Mission Planner's ParamFile.loadParamFile).
 */
export const VOLATILE_PARAMS = new Set([
  'SYSID_SW_MREV', 'WP_TOTAL', 'CMD_TOTAL', 'FENCE_TOTAL', 'SYS_NUM_RESETS', 'ARSPD_OFFSET', 'GND_ABS_PRESS',
  'GND_TEMP', 'BARO1_GND_PRESS', 'BARO2_GND_PRESS', 'BARO3_GND_PRESS', 'BARO_GND_TEMP', 'CMD_INDEX',
  'LOG_LASTFILE', 'FORMAT_VERSION',
]);

export interface ParsedParamFile {
  values: Map<string, number>;
  /** Volatile parameters present in the file and ignored. */
  skipped: string[];
  errors: string[];
}

/**
 * Reads Mission Planner / MAVProxy ("NAME,VALUE" or "NAME VALUE", # comments) and
 * QGroundControl ("sysid compid NAME VALUE type", tab separated) parameter files.
 */
export function parseParamFile(text: string): ParsedParamFile {
  const values = new Map<string, number>();
  const skipped: string[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    let items = line.split(/[\s,]+/).filter(Boolean);
    if (items.length >= 5 && /^\d+$/.test(items[0]) && /^\d+$/.test(items[1])) items = items.slice(2); // QGC
    if (items.length < 2) return;
    const [name, valueText] = items;
    const value = Number(valueText);
    if (!/^[A-Z0-9_]{1,16}$/i.test(name) || !Number.isFinite(value) || valueText === '') {
      errors.push(`line ${i + 1}: cannot read "${raw}"`);
      return;
    }
    if (VOLATILE_PARAMS.has(name)) {
      skipped.push(name);
      return;
    }
    values.set(name, value);
  });
  return { values, skipped, errors };
}

/** Shortest decimal text that is the same float32 (or integer) the autopilot stores. */
export function formatParamValue(type: Param['type'], v: number): string {
  if (isIntegerType(type)) return String(Math.round(v));
  const f = Math.fround(v);
  for (let p = 1; p <= 9; p++) {
    const x = Number(f.toPrecision(p));
    if (Math.fround(x) === f) return String(x);
  }
  return String(f);
}

/** Mission Planner format: sorted "NAME,VALUE" lines. */
export function formatParamFile(params: Iterable<Param>, header?: string): string {
  const lines = [...params]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((p) => `${p.name},${formatParamValue(p.type, p.value)}`);
  const head = header ? header.split('\n').map((l) => `# ${l}`) : [];
  return [...head, ...lines, ''].join('\n');
}

export interface ParamDiff {
  name: string;
  /** Value on the vehicle; undefined if the vehicle has no such parameter. */
  current?: number;
  file: number;
}

/** Parameters whose file value differs from what the vehicle stores, plus ones the vehicle lacks. */
export function diffParams(vehicle: ReadonlyMap<string, Param>, file: ReadonlyMap<string, number>): ParamDiff[] {
  const out: ParamDiff[] = [];
  for (const [name, value] of file) {
    const p = vehicle.get(name);
    if (!p) out.push({ name, file: value });
    else if (storedValue(p.type, value) !== storedValue(p.type, p.value)) out.push({ name, current: p.value, file: value });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}
