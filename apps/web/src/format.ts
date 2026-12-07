import { MAV_STATE, MAV_TYPE, GPS_FIX_TYPE } from '@gcs/mavlink';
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

/** MAV_SEVERITY -> css class */
export const severityClass = (s: number) => (s <= 3 ? 'sev-error' : s === 4 ? 'sev-warn' : s <= 6 ? 'sev-info' : 'sev-debug');

/** Offer bytes or text as a file download. */
export function saveFile(name: string, data: BlobPart, type = 'application/octet-stream'): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Seconds since boot as m:ss.s (or h:mm:ss). */
export function logTime(t: number, decimals = 1): string {
  const sign = t < 0 ? '-' : '';
  t = Math.abs(t);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = s.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0');
  return h ? `${sign}${h}:${String(m).padStart(2, '0')}:${ss.split('.')[0].padStart(2, '0')}` : `${sign}${m}:${ss}`;
}

export const kib = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
