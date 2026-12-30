import type { GcsLink } from './link.ts';
import type { Firmware } from './modes.ts';

/**
 * Decides what to say and when (issue #3): airspeed and other values read out in chosen flight
 * modes, a low-airspeed warning, and announcements. No speech here: the UI words and speaks it.
 */
export const CALLOUT_VALUES = ['airspeed', 'altitude', 'groundspeed', 'climb', 'throttle', 'voltage', 'remaining'] as const;
export type CalloutValue = (typeof CALLOUT_VALUES)[number];
export const SPEED_UNITS = { ms: 1, kmh: 3.6, kt: 1.943844 } as const;
export type SpeedUnit = keyof typeof SPEED_UNITS;

export interface CalloutSettings {
  enabled: boolean;
  /** Custom modes to speak in, per firmware. */
  modes: Partial<Record<Firmware, number[]>>;
  values: CalloutValue[];
  /** Seconds between callouts. */
  interval: number;
  /** Also speak as soon as the airspeed changed by this much, in the chosen unit; 0 = off. */
  change: number;
  unit: SpeedUnit;
  armedOnly: boolean;
  low: {
    enabled: boolean;
    /** min: the autopilot's minimum airspeed parameter; stall: AIRSPEED_STALL; manual: `speed`. */
    source: 'min' | 'stall' | 'manual';
    /** m/s */
    speed: number;
    /** m/s above the parameter */
    margin: number;
    /** Seconds between warnings. */
    interval: number;
  };
  announce: { mode: boolean; arm: boolean; link: boolean; status: boolean };
}

/** Allowed ranges, for the settings screen and for stored settings. */
export const CALLOUT_LIMITS = {
  interval: { min: 1, max: 60, step: 0.5 },
  change: { min: 0, max: 50, step: 0.5 },
  lowSpeed: { min: 1, max: 100, step: 0.5 },
  lowMargin: { min: 0, max: 20, step: 0.5 },
  lowInterval: { min: 1, max: 10, step: 0.5 },
} as const;

const PLANE_FBWA = 5;

export function sanitizeCalloutSettings(raw?: unknown): CalloutSettings {
  const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
  const s = obj(raw);
  const low = obj(s.low);
  const ann = obj(s.announce);
  const bool = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  const num = (x: unknown, d: number, l: { min: number; max: number }) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(l.max, Math.max(l.min, x)) : d);
  const modes: CalloutSettings['modes'] = { plane: [PLANE_FBWA] };
  for (const [fw, list] of Object.entries(obj(s.modes))) {
    if (Array.isArray(list)) modes[fw as Firmware] = list.filter((m): m is number => Number.isInteger(m));
  }
  return {
    enabled: bool(s.enabled, true),
    modes,
    values: Array.isArray(s.values) ? CALLOUT_VALUES.filter((v) => (s.values as unknown[]).includes(v)) : ['airspeed'],
    interval: num(s.interval, 4, CALLOUT_LIMITS.interval),
    change: num(s.change, 0, CALLOUT_LIMITS.change),
    unit: typeof s.unit === 'string' && Object.hasOwn(SPEED_UNITS, s.unit) ? (s.unit as SpeedUnit) : 'ms',
    armedOnly: bool(s.armedOnly, true),
    low: {
      enabled: bool(low.enabled, true),
      source: low.source === 'stall' || low.source === 'manual' ? low.source : 'min',
      speed: num(low.speed, 12, CALLOUT_LIMITS.lowSpeed),
      margin: num(low.margin, 1, CALLOUT_LIMITS.lowMargin),
      interval: num(low.interval, 1.5, CALLOUT_LIMITS.lowInterval),
    },
    announce: { mode: bool(ann.mode, false), arm: bool(ann.arm, false), link: bool(ann.link, false), status: bool(ann.status, false) },
  };
}

/** The airspeed (m/s) below which to warn, or undefined if the vehicle doesn't have the parameter (or it isn't set). */
export function lowAirspeed(low: CalloutSettings['low'], param: (name: string) => number | undefined): number | undefined {
  if (low.source === 'manual') return low.speed;
  const names = low.source === 'stall' ? ['AIRSPEED_STALL'] : ['AIRSPEED_MIN', 'ARSPD_FBW_MIN']; // 4.5+, older
  for (const n of names) {
    const v = param(n);
    if (v !== undefined && v > 0) return v + low.margin;
  }
  return undefined;
}

export interface CalloutSample {
  t: number;
  firmware: Firmware;
  mode: number;
  modeName: string;
  armed: boolean;
  airspeed: number;
  groundspeed: number;
  altitude: number;
  climb: number;
  throttle: number;
  /** undefined: no battery monitor */
  voltage?: number;
  remaining?: number;
}

export type Say =
  | { kind: 'values'; values: [CalloutValue, number][] }
  | { kind: 'lowSpeed'; speed: number }
  | { kind: 'mode'; name: string }
  | { kind: 'armed' | 'disarmed' | 'linkLost' | 'linkRestored' }
  | { kind: 'status'; text: string };

/** No airspeed for this long counts as lost telemetry: silence must not sound like "all fine". */
const STALE_MS = 3000;
const LOW_CLEAR = 0.5;
/** Callouts triggered by a change keep this distance, so that they stay understandable. */
const CHANGE_GAP_MS = 1000;
const REPEAT_STATUS_MS = 10_000;

export class Callouts {
  private s = sanitizeCalloutSettings();
  private last?: CalloutSample;
  private spokenAt = -Infinity;
  private spokenSpeed?: number;
  private low = false;
  private lowAt = -Infinity;
  /** Reached a safe airspeed since the last time on the ground: before that, being slow is normal. */
  private flown = false;
  private lost = false;
  private statusAt = new Map<string, number>();

  configure(settings: unknown): void {
    this.s = sanitizeCalloutSettings(settings);
  }

  /** The connection was closed. `unexpected`: not by the user, so tell them if callouts were on. */
  disconnected(unexpected: boolean): Say[] {
    const out = unexpected ? this.loseLink() : [];
    this.last = undefined;
    this.flown = this.low = false;
    this.spokenAt = this.lowAt = -Infinity;
    if (!unexpected) this.lost = false;
    return out;
  }

  sample(x: CalloutSample, param: (name: string) => number | undefined): Say[] {
    const { s } = this;
    const out: Say[] = [];
    const prev = this.last;
    this.last = x;

    if (this.lost) {
      this.lost = false;
      this.spokenAt = this.lowAt = -Infinity;
      out.push({ kind: 'linkRestored' });
    }
    if (prev && s.enabled) {
      if (s.announce.arm && x.armed !== prev.armed) out.push({ kind: x.armed ? 'armed' : 'disarmed' });
      if (s.announce.mode && x.mode !== prev.mode && this.allowed(x)) out.push({ kind: 'mode', name: x.modeName });
    }

    const onGround = x.groundspeed < 3 && x.altitude < 3;
    const limit = s.low.enabled ? lowAirspeed(s.low, param) : undefined;
    if (onGround || !x.armed) this.flown = false;
    else if (limit !== undefined && x.airspeed >= limit + LOW_CLEAR) this.flown = true;

    if (!this.active(x) || onGround) {
      this.low = false;
      this.spokenAt = this.lowAt = -Infinity;
      return out;
    }

    const speed = x.airspeed * SPEED_UNITS[s.unit];
    this.low = this.flown && limit !== undefined && x.airspeed < limit + (this.low ? LOW_CLEAR : 0);
    if (this.low) {
      if (x.t - this.lowAt >= s.low.interval * 1000) {
        this.lowAt = this.spokenAt = x.t;
        this.spokenSpeed = speed;
        out.push({ kind: 'lowSpeed', speed });
      }
      return out;
    }
    this.lowAt = -Infinity; // the next low-speed warning comes at once

    const since = x.t - this.spokenAt;
    const changed = s.change > 0 && s.values.includes('airspeed') && this.spokenSpeed !== undefined
      && Math.abs(speed - this.spokenSpeed) >= s.change && since >= CHANGE_GAP_MS;
    if (since >= s.interval * 1000 || changed) {
      const values = this.values(x);
      if (values.length) {
        this.spokenAt = x.t;
        this.spokenSpeed = speed;
        out.push({ kind: 'values', values });
      }
    }
    return out;
  }

  /** Call about twice a second: notices that telemetry stopped. */
  tick(now: number, linkLost: boolean): Say[] {
    // Fresh airspeed wins: after a loss the link stays marked lost until the next heartbeat
    return this.last && now - this.last.t > STALE_MS && (linkLost || this.active(this.last)) ? this.loseLink() : [];
  }

  /** STATUSTEXT from the vehicle; severity <= 4 is warning or worse. */
  status(t: number, severity: number, text: string): Say[] {
    if (!this.s.enabled || !this.s.announce.status || severity > 4 || (this.s.armedOnly && !this.last?.armed)) return [];
    if (t - (this.statusAt.get(text) ?? -Infinity) < REPEAT_STATUS_MS) return [];
    this.statusAt.set(text, t);
    if (this.statusAt.size > 50) this.statusAt.delete(this.statusAt.keys().next().value!);
    return [{ kind: 'status', text }];
  }

  private allowed = (x: CalloutSample) => this.s.enabled && (x.armed || !this.s.armedOnly);
  private active = (x: CalloutSample) => this.allowed(x) && !!this.s.modes[x.firmware]?.includes(x.mode) && (this.s.values.length > 0 || this.s.low.enabled);

  private loseLink(): Say[] {
    const x = this.last;
    if (this.lost || !x || !(this.active(x) || (this.s.announce.link && this.allowed(x)))) return [];
    this.lost = true;
    return [{ kind: 'linkLost' }];
  }

  private values(x: CalloutSample): [CalloutValue, number][] {
    const k = SPEED_UNITS[this.s.unit];
    const v: Record<CalloutValue, number | undefined> = {
      airspeed: x.airspeed * k, groundspeed: x.groundspeed * k, altitude: x.altitude, climb: x.climb,
      throttle: x.throttle, voltage: x.voltage, remaining: x.remaining,
    };
    return this.s.values.flatMap((n) => (v[n] === undefined ? [] : [[n, v[n]!] as [CalloutValue, number]]));
  }
}

/** Runs the callouts on a link's telemetry. Returns a function that stops it. */
export function monitorCallouts(link: GcsLink, c: Callouts, say: (s: Say) => void, now: () => number = Date.now): () => void {
  const off = link.on('VFR_HUD', (m) => {
    const v = link.vehicle;
    if (!v || !link.isFromVehicle(m)) return;
    const battery = v.battery.voltage > 0;
    c.sample({
      t: now(), firmware: v.firmware, mode: v.customMode, modeName: v.modeName, armed: v.armed,
      airspeed: v.hud.airspeed, groundspeed: v.hud.groundspeed, climb: v.hud.climb, throttle: v.hud.throttle, altitude: v.position.altRel,
      voltage: battery ? v.battery.voltage : undefined, remaining: battery && v.battery.remaining >= 0 ? v.battery.remaining : undefined,
    }, (n) => link.params.params.get(n)?.value).forEach(say);
  });
  const timer = setInterval(() => c.tick(now(), link.status === 'lost').forEach(say), 500);
  return () => {
    off();
    clearInterval(timer);
  };
}
