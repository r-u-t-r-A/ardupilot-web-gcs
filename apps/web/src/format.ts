import { MAV_STATE, MAV_SYS_STATUS_SENSOR, MAV_TYPE, GPS_FIX_TYPE } from '@gcs/mavlink';
import type { FirmwareVersion } from '@gcs/vehicle';

const enumName = (e: Record<number, string>, v: number, prefix: string) => {
  const n = e[v];
  return typeof n === 'string' ? n.slice(prefix.length).replace(/_/g, ' ') : String(v);
};

export const mavTypeName = (t: number) => enumName(MAV_TYPE as unknown as Record<number, string>, t, 'MAV_TYPE_');
export const mavStateName = (s: number) => enumName(MAV_STATE as unknown as Record<number, string>, s, 'MAV_STATE_');
export const gpsFixName = (f: number) => enumName(GPS_FIX_TYPE as unknown as Record<number, string>, f, 'GPS_FIX_TYPE_');

export function versionString(v?: FirmwareVersion): string {
  if (!v) return '—';
  const t = v.type === 'official' ? '' : `-${v.type}`;
  return `${v.major}.${v.minor}.${v.patch}${t}${v.gitHash ? ` (${v.gitHash})` : ''}`;
}

export const hex4 = (n: number) => n.toString(16).padStart(4, '0');

/** Names of sensors that are present and enabled but report unhealthy (SYS_STATUS). */
export function unhealthySensors(present: number, enabled: number, health: number): string[] {
  const bad = present & enabled & ~health;
  const out: string[] = [];
  for (let bit = 0; bit < 32; bit++) {
    const mask = (1 << bit) >>> 0;
    if ((bad >>> 0) & mask) out.push(enumName(MAV_SYS_STATUS_SENSOR as unknown as Record<number, string>, mask, 'MAV_SYS_STATUS_SENSOR_'));
  }
  return out;
}

/** MAV_SEVERITY -> css class */
export const severityClass = (s: number) => (s <= 3 ? 'sev-error' : s === 4 ? 'sev-warn' : s <= 6 ? 'sev-info' : 'sev-debug');
