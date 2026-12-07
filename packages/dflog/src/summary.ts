import type { DataFlashLog } from './log.ts';

/** What the review screen shows besides plots: vehicle, modes, messages, events, parameters, track. */
export interface LogSummary {
  /** e.g. "ArduCopter V4.7.0-dev (0b96145f)" */
  firmware?: string;
  vehicle: 'copter' | 'plane' | 'rover' | 'sub' | 'tracker' | 'unknown';
  /** Seconds since boot of the first and last timestamped message. */
  start: number;
  end: number;
  modes: { t: number; mode: number; reason: number }[];
  messages: { t: number; text: string }[];
  events: { t: number; id: number }[];
  errors: { t: number; subsys: number; code: number }[];
  params: Record<string, number>;
  /** [seconds, lat, lng, alt] from GPS instance 0 (or POS), decimated to at most ~4000 points. */
  track: [number, number, number, number][];
  /** First GPS week/ms seen, to show wall-clock time. */
  gpsTime?: { t: number; week: number; ms: number };
}

const VEHICLES: [RegExp, LogSummary['vehicle']][] = [[/ArduCopter|Copter/i, 'copter'], [/ArduPlane|Plane/i, 'plane'], [/Rover|ArduRover/i, 'rover'], [/ArduSub/i, 'sub'], [/AntennaTracker/i, 'tracker']];

export function summarize(log: DataFlashLog): LogSummary {
  const s: LogSummary = { vehicle: 'unknown', start: Infinity, end: -Infinity, modes: [], messages: [], events: [], errors: [], params: {}, track: [] };
  const sec = (r: Record<string, unknown>) => Number(r.TimeUS ?? 0) / 1e6;
  for (const r of log.records('MSG')) {
    const text = String(r.Message);
    s.messages.push({ t: sec(r), text });
    if (!s.firmware && /^(Ardu\w+|Rover|AntennaTracker|Blimp)\s+V\d/.test(text)) s.firmware = text;
  }
  const ver = log.record('VER', 0);
  if (!s.firmware && ver?.FWS) s.firmware = String(ver.FWS);
  if (s.firmware) s.vehicle = VEHICLES.find(([re]) => re.test(s.firmware!))?.[1] ?? 'unknown';
  for (const r of log.records('MODE')) s.modes.push({ t: sec(r), mode: Number(r.ModeNum ?? r.Mode), reason: Number(r.Rsn ?? 0) });
  for (const r of log.records('EV')) s.events.push({ t: sec(r), id: Number(r.Id) });
  for (const r of log.records('ERR')) s.errors.push({ t: sec(r), subsys: Number(r.Subsys), code: Number(r.ECode) });
  for (const r of log.records('PARM')) s.params[String(r.Name)] = Number(r.Value);
  for (const { name, format } of log.types()) {
    if (!format.columns.includes('TimeUS')) continue;
    const ts = log.series(name, 'TimeUS');
    if (ts.t.length) {
      s.start = Math.min(s.start, ts.t[0]);
      s.end = Math.max(s.end, ts.t[ts.t.length - 1]);
    }
  }
  if (!Number.isFinite(s.start)) s.start = s.end = 0;
  const src = log.count('GPS') ? 'GPS' : log.count('POS') ? 'POS' : undefined;
  if (src) {
    const inst = log.instances(src).length ? 0 : undefined;
    const lat = log.series(src, 'Lat', inst);
    const lng = log.series(src, 'Lng', inst);
    const alt = log.series(src, 'Alt', inst);
    const status = src === 'GPS' ? log.series('GPS', 'Status', inst).v : undefined;
    const step = Math.max(1, Math.ceil(lat.t.length / 4000));
    for (let i = 0; i < lat.t.length; i += step) {
      if (status && status[i] < 3) continue; // no 3D fix: position is meaningless
      if (lat.v[i] === 0 && lng.v[i] === 0) continue;
      s.track.push([lat.t[i], lat.v[i], lng.v[i], alt.v[i] ?? 0]);
    }
    if (src === 'GPS') {
      const wk = log.series('GPS', 'GWk', inst);
      const ms = log.series('GPS', 'GMS', inst);
      const i = wk.v.findIndex((w) => w > 0);
      if (i >= 0) s.gpsTime = { t: wk.t[i], week: wk.v[i], ms: ms.v[i] };
    }
  }
  return s;
}

/** Wall-clock time of a log timestamp, when the log has GPS time (GPS epoch 1980-01-06, minus leap seconds). */
export function wallClock(s: LogSummary, t: number): Date | undefined {
  if (!s.gpsTime) return undefined;
  const LEAP = 18; // GPS - UTC since 2017
  const gpsEpoch = Date.UTC(1980, 0, 6);
  return new Date(gpsEpoch + s.gpsTime.week * 604800000 + s.gpsTime.ms + (t - s.gpsTime.t) * 1000 - LEAP * 1000);
}
