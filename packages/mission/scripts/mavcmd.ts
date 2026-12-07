/**
 * Converts Mission Planner's mavcmd.xml (the parameter labels of each mission command, per
 * vehicle) into src/mavcmd.json keyed by MAVLink command id.
 *   npx tsx packages/mission/scripts/mavcmd.ts /path/to/MissionPlanner/mavcmd.xml
 * Mission Planner names commands as its C# MAV_CMD enum does: MAVLink's name without
 * "MAV_CMD_NAV_" / "MAV_CMD_" (WAYPOINT = MAV_CMD_NAV_WAYPOINT).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAV_CMD } from '@gcs/mavlink';

const xml = readFileSync(process.argv[2], 'utf8');
const GROUPS: Record<string, string> = { AC2: 'copter', APM: 'plane', APRover: 'rover' };
const out: Record<string, Record<number, string[]>> = {};
const unknown: string[] = [];
for (const [, group, body] of xml.matchAll(/<(AC2|APM|APRover)>([\s\S]*?)<\/\1>/g)) {
  const table: Record<number, string[]> = {};
  for (const [, name, inner] of body.matchAll(/<([A-Z][A-Z0-9_]*)>([\s\S]*?)<\/\1>/g)) {
    const id = (MAV_CMD as unknown as Record<string, number>)[`MAV_CMD_NAV_${name}`] ?? (MAV_CMD as unknown as Record<string, number>)[`MAV_CMD_${name}`];
    if (id === undefined) {
      unknown.push(`${group}/${name}`);
      continue;
    }
    // P1..P4, X, Y, Z labels; Z marked "alt" is an altitude in the item's frame
    table[id] = ['P1', 'P2', 'P3', 'P4', 'X', 'Y', 'Z'].map((tag) => (inner.match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`))?.[1] ?? '').trim());
  }
  out[GROUPS[group]] = table;
}
const dest = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'mavcmd.json');
writeFileSync(dest, JSON.stringify(out));
console.log(Object.entries(out).map(([k, v]) => `${k}: ${Object.keys(v).length} commands`).join(', '));
if (unknown.length) console.log(`not in the MAVLink dialect (skipped): ${unknown.join(' ')}`);
