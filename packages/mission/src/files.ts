import { MAV_FRAME } from '@gcs/mavlink';
import { normalizeFrame, type MissionItem } from './types.ts';

/**
 * Mission files.
 * - .waypoints / .txt: "QGC WPL 110" text, the format Mission Planner saves (item 0 = home).
 * - .plan: QGroundControl JSON (simple items only; complex items like surveys are refused).
 */
export class MissionFileError extends Error {}

export interface MissionFile {
  /** Home position, when the file has one. */
  home?: { lat: number; lon: number; alt: number };
  items: MissionItem[];
}

export function parseWaypoints(text: string): MissionFile {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!/^QGC WPL 1[01]0/.test(lines[0] ?? '')) throw new MissionFileError('Not a waypoint file (expected "QGC WPL 110" header)');
  const rows = lines.slice(1).map((l, i) => {
    const f = l.split(/\t| +/);
    if (f.length < 12) throw new MissionFileError(`Line ${i + 2}: expected 12 fields, got ${f.length}`);
    const n = f.map(Number);
    if (n.slice(0, 12).some((x) => !Number.isFinite(x))) throw new MissionFileError(`Line ${i + 2}: not a number`);
    return { seq: n[0], item: { current: n[1], frame: normalizeFrame(n[2]), command: n[3], param1: n[4], param2: n[5], param3: n[6], param4: n[7], x: n[8], y: n[9], z: n[10], autocontinue: n[11] } as MissionItem };
  });
  // Item 0 is home (Mission Planner writes it with current = 1)
  const homeRow = rows.find((r) => r.seq === 0);
  return {
    home: homeRow ? { lat: homeRow.item.x, lon: homeRow.item.y, alt: homeRow.item.z } : undefined,
    items: rows.filter((r) => r.seq !== 0).map((r) => ({ ...r.item, current: 0 })),
  };
}

/** Mission Planner's exact layout (FlightPlanner.cs): home with 7/6 decimals, items with 8/6, CRLF. */
export function formatWaypoints(file: MissionFile): string {
  const home = file.home ?? { lat: 0, lon: 0, alt: 0 };
  const lines = ['QGC WPL 110', `0\t1\t0\t16\t0\t0\t0\t0\t${home.lat.toFixed(7)}\t${home.lon.toFixed(7)}\t${home.alt.toFixed(6)}\t1`];
  file.items.forEach((it, i) => {
    const p8 = [it.param1, it.param2, it.param3, it.param4, it.x, it.y].map((v) => v.toFixed(8));
    lines.push([i + 1, 0, it.frame, it.command, ...p8, it.z.toFixed(6), 1].join('\t'));
  });
  return lines.join('\r\n') + '\r\n';
}

export function parsePlan(text: string): MissionFile {
  let j: { fileType?: string; mission?: { items?: Record<string, unknown>[]; plannedHomePosition?: number[] } };
  try {
    j = JSON.parse(text);
  } catch {
    throw new MissionFileError('Not a .plan file (not JSON)');
  }
  if (j.fileType !== 'Plan' || !j.mission) throw new MissionFileError('Not a QGroundControl .plan file');
  const items: MissionItem[] = [];
  for (const it of j.mission.items ?? []) {
    if (it.type !== 'SimpleItem') throw new MissionFileError(`"${String(it.complexItemType ?? it.type)}" items (surveys, corridors...) are not supported yet`);
    const p = (it.params as (number | null)[]) ?? [];
    const v = (i: number) => (typeof p[i] === 'number' ? (p[i] as number) : 0);
    items.push({ command: Number(it.command), frame: normalizeFrame(Number(it.frame)), autocontinue: it.autoContinue === false ? 0 : 1, param1: v(0), param2: v(1), param3: v(2), param4: v(3), x: v(4), y: v(5), z: v(6) });
  }
  const h = j.mission.plannedHomePosition;
  return { items, home: h ? { lat: h[0], lon: h[1], alt: h[2] } : undefined };
}

export function parseMissionFile(name: string, text: string): MissionFile {
  return /\.plan$/i.test(name) ? parsePlan(text) : parseWaypoints(text);
}
