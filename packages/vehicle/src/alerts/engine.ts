import type { Alert, AlertContext, AlertLevel, AlertSettings, AlertSnapshot, Detector, DetectorSettings, Sample } from './types.ts';
import { throttleAirspeed } from './throttle-airspeed.ts';

export const DETECTORS: readonly Detector[] = [throttleAirspeed];

/** An alert must be back to normal this long before it clears. */
const CLEAR_MS = 5000;
/** The same alert coming back this soon continues the old one (still acknowledged, not spoken again). */
const COOLDOWN_MS = 60_000;
/** A suspected deviation is dropped if the data can't confirm it for this long. */
const PENDING_TIMEOUT_MS = 30_000;
/** Telemetry gap after which the collected samples no longer describe "just now". */
const GAP_MS = 30_000;
const MAX_RECENT = 50;

export const defaultDetectorSettings = (d: Detector): DetectorSettings => ({
  enabled: 'auto', severity: 'warning', voice: true, values: Object.fromEntries(d.settings.map((s) => [s.key, s.default])),
});

/** Settings from storage: anything missing or invalid falls back to the default, numbers are clamped. */
export function sanitizeAlertSettings(raw: unknown, detectors = DETECTORS): AlertSettings {
  const obj = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});
  const all = obj(raw);
  return Object.fromEntries(detectors.map((d) => {
    const out = defaultDetectorSettings(d);
    const s = obj(all[d.id]);
    if (s.enabled === 'on' || s.enabled === 'off') out.enabled = s.enabled;
    if (s.severity === 'critical') out.severity = 'critical';
    if (typeof s.voice === 'boolean') out.voice = s.voice;
    const values = obj(s.values);
    for (const n of d.settings) {
      const v = values[n.key];
      if (typeof v === 'number' && Number.isFinite(v)) out.values[n.key] = Math.min(n.max, Math.max(n.min, v));
    }
    return [d.id, out];
  }));
}

/** Why a detector runs or not, for the engine and the settings screen alike. */
export function detectorStatus(d: Detector, s: DetectorSettings, ctx: Pick<AlertContext, 'firmware' | 'airspeedSensor'>): 'on' | 'reduced' | 'off' | 'noSensor' | 'unsupported' {
  if (!d.firmware.includes(ctx.firmware)) return 'unsupported';
  if (s.enabled === 'off') return 'off';
  if (!d.needsAirspeedSensor || ctx.airspeedSensor) return 'on';
  return s.enabled === 'on' ? 'reduced' : 'noSensor';
}

interface State {
  /** Baseline as it was when the deviation started. Without this the fault itself would become the baseline. */
  frozen?: readonly Sample[];
  /** After a recovery: the baseline from before the fault, and when normal flight resumed. Skips the faulty samples. */
  before?: { samples: readonly Sample[]; since: number };
  /** Milliseconds the deviation was seen (undecidable moments don't count). */
  held: number;
  lastSeen: number;
  okSince?: number;
  alert?: Alert;
  last?: Alert;
}

/**
 * Runs the detectors over a rolling buffer of samples and turns their verdicts into alerts:
 * raised after `hold` seconds, cleared with hysteresis, reset when flight conditions change.
 * Time comes from the samples only.
 */
export class AlertEngine {
  private samples: Sample[] = [];
  private states = new Map<string, State>();
  private recent: Alert[] = [];
  private settings: AlertSettings;
  private nextId = 1;
  private published = 0;

  constructor(private readonly detectors: readonly Detector[] = DETECTORS) {
    this.settings = sanitizeAlertSettings(undefined, detectors);
  }

  configure(settings: unknown): void {
    this.settings = sanitizeAlertSettings(settings, this.detectors);
  }

  snapshot(): AlertSnapshot {
    const active = [...this.states.values()].flatMap((s) => (s.alert ? [{ ...s.alert }] : []));
    return { active, recent: this.recent.map((a) => ({ ...a })) };
  }

  ack(id: number): void {
    for (const s of this.states.values()) if (s.alert?.id === id) s.alert.acked = true;
  }

  /** Forget everything collected; alerts that are up end. */
  reset(): void {
    for (const s of this.states.values()) this.end(s, 'reset');
    this.states.clear();
    this.samples = [];
  }

  /** Adds a sample; true if the snapshot is worth publishing again. */
  push(s: Sample, ctx: AlertContext): boolean {
    let changed = false;
    const last = this.samples[this.samples.length - 1];
    if (last && (s.t < last.t || s.mode !== last.mode || s.armed !== last.armed)) {
      changed = this.states.size > 0 && [...this.states.values()].some((x) => x.alert);
      this.reset();
    } else if (last && s.t - last.t > GAP_MS) {
      this.samples = []; // alerts that are up keep their own baseline
    }
    if (!s.armed) {
      this.samples = [s]; // only to notice arming
      return changed;
    }
    const dt = this.samples.length ? s.t - this.samples[this.samples.length - 1].t : 0;
    this.samples.push(s);

    let keep = 0;
    for (const d of this.detectors) {
      const set = this.settings[d.id];
      const cfg = set.values;
      keep = Math.max(keep, cfg.window + cfg.baseline);
      const status = detectorStatus(d, set, ctx);
      if (status !== 'on' && status !== 'reduced') {
        const st = this.states.get(d.id);
        if (st?.alert) changed = true;
        if (st) this.end(st, 'reset');
        this.states.delete(d.id);
        continue;
      }
      changed = this.step(d, set, s.t, Math.min(dt, 2000), ctx, status === 'reduced') || changed;
    }
    const from = s.t - keep * 1000;
    let drop = 0;
    while (this.samples[drop].t < from) drop++;
    if (drop) this.samples.splice(0, drop);
    if (changed) this.published = s.t;
    return changed;
  }

  private step(d: Detector, set: DetectorSettings, t: number, dt: number, ctx: AlertContext, reduced: boolean): boolean {
    const cfg = set.values;
    let st = this.states.get(d.id);
    if (!st) this.states.set(d.id, (st = { held: 0, lastSeen: t }));
    const split = t - cfg.window * 1000;
    const recent = this.samples.filter((x) => x.t >= split);
    const from = split - cfg.baseline * 1000;
    if (st.before && from >= st.before.since) st.before = undefined; // enough normal flight since
    const since = st.before?.since ?? from;
    const baseline = st.frozen ?? [
      // As much of the old baseline as the time since the recovery doesn't fill yet
      ...(st.before?.samples.filter((x, _, all) => x.t >= all[0].t + (split - since)) ?? []),
      ...this.samples.filter((x) => x.t < split && x.t >= since),
    ];
    const verdict = d.evaluate({ recent, baseline, cfg, ctx, active: !!st.alert });

    if (verdict === 'unknown') {
      st.okSince = undefined;
      if (!st.alert && st.frozen && t - st.lastSeen > PENDING_TIMEOUT_MS) this.release(st);
      return false;
    }
    if (verdict === 'ok') {
      if (!st.alert) {
        this.release(st);
        return false;
      }
      st.okSince ??= t;
      if (t - st.okSince < CLEAR_MS) return false;
      if (st.frozen?.length) st.before = { samples: st.frozen, since: st.okSince };
      this.end(st, 'recovered', t);
      this.release(st);
      return true;
    }

    st.okSince = undefined;
    st.lastSeen = t;
    if (st.frozen) st.held += dt;
    st.frozen ??= baseline;
    const level: AlertLevel = verdict.level ?? set.severity;
    const a = st.alert;
    if (a) {
      const worse = level === 'critical' && a.level !== 'critical';
      // A critical alert stays critical until it clears; its text must match its level
      if (a.level === 'critical' && level !== 'critical') return false;
      Object.assign(a, { code: verdict.code, values: verdict.values, level });
      if (worse) a.acked = false;
      return worse || t - this.published >= 1000;
    }
    if (!verdict.immediate && st.held < cfg.hold * 1000) return false;
    const prev = st.last;
    const again = prev?.cleared !== undefined && prev.end === 'recovered' && t - prev.cleared < COOLDOWN_MS
      && !(level === 'critical' && prev.level !== 'critical');
    if (again) this.recent = this.recent.filter((x) => x.id !== prev.id);
    st.alert = {
      id: again ? prev.id : this.nextId++, detector: d.id, code: verdict.code, level, values: verdict.values,
      raised: again ? prev.raised : t, acked: again ? prev.acked : false, reduced,
    };
    return true;
  }

  private release(st: State): void {
    st.frozen = undefined;
    st.held = 0;
    st.okSince = undefined;
  }

  private end(st: State, end: 'recovered' | 'reset', t = this.samples[this.samples.length - 1]?.t ?? 0): void {
    if (!st.alert) return;
    st.last = { ...st.alert, cleared: t, end };
    st.alert = undefined;
    this.recent = [st.last, ...this.recent].slice(0, MAX_RECENT);
  }
}
