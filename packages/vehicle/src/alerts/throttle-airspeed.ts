import { PLANE_MODE as M } from '@gcs/mavlink';
import type { Detector, Sample, Verdict } from './types.ts';

/** Modes where the autopilot drives the throttle (TECS) to hold height and airspeed. */
const TECS_MODES = new Set<number>([
  M.PLANE_MODE_AUTO, M.PLANE_MODE_RTL, M.PLANE_MODE_LOITER, M.PLANE_MODE_CIRCLE, M.PLANE_MODE_GUIDED,
  M.PLANE_MODE_FLY_BY_WIRE_B, M.PLANE_MODE_CRUISE, M.PLANE_MODE_AVOID_ADSB,
]);
/** The other modes with ordinary forward flight; the rest (Q-modes, TAKEOFF, AUTOLAND, THERMAL...) are not monitored. */
const MANUAL_THROTTLE_MODES = new Set<number>([
  M.PLANE_MODE_MANUAL, M.PLANE_MODE_STABILIZE, M.PLANE_MODE_TRAINING, M.PLANE_MODE_ACRO,
  M.PLANE_MODE_FLY_BY_WIRE_A, M.PLANE_MODE_AUTOTUNE,
]);

/** Below this the motor is idling: gliding or on the ground. */
const MIN_THROTTLE = 10;
const MIN_AIRSPEED = 3;
/** Speeding up faster than this (m/s²): the speed has not settled, so it can't be compared yet. */
const ACCELERATING = 0.15;
/** An alert clears once the deviation is below this part of its threshold. */
const CLEAR_RATIO = 0.7;
const MAX_ROLL_SINKING = 30;
const SMOOTH_MS = 5000;

const median = (xs: number[]): number => {
  const s = xs.sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const med = (xs: readonly Sample[], key: 'throttle' | 'airspeed' | 'climb') => median(xs.map((s) => s[key]));

/** Least-squares slope of the airspeed, m/s². */
function acceleration(xs: readonly Sample[]): number {
  const t0 = xs[0].t;
  const mt = xs.reduce((n, s) => n + (s.t - t0) / 1000, 0) / xs.length;
  const mv = xs.reduce((n, s) => n + s.airspeed, 0) / xs.length;
  let num = 0;
  let den = 0;
  for (const s of xs) {
    const dt = (s.t - t0) / 1000 - mt;
    num += dt * (s.airspeed - mv);
    den += dt * dt;
  }
  return den ? num / den : 0;
}

/**
 * Samples in level, unaccelerated-by-turns flight. Climb and roll are averaged over 5 s: a gust
 * moves single samples past the limits, but only a real climb or turn moves the average.
 */
function levelFlight(xs: readonly Sample[], maxClimb: number, maxRoll: number): Sample[] {
  const out: Sample[] = [];
  let a = 0;
  let b = 0;
  let climb = 0;
  let roll = 0;
  for (const s of xs) {
    while (b < xs.length && xs[b].t <= s.t + SMOOTH_MS / 2) {
      climb += xs[b].climb;
      roll += xs[b++].roll;
    }
    while (xs[a].t < s.t - SMOOTH_MS / 2) {
      climb -= xs[a].climb;
      roll -= xs[a++].roll;
    }
    const n = b - a;
    if (Math.abs(climb / n) < maxClimb && Math.abs(roll / n) < maxRoll && s.throttle > MIN_THROTTLE && s.airspeed > MIN_AIRSPEED) out.push(s);
  }
  return out;
}

/**
 * Loss of thrust or extra drag on a plane (issue #4): in steady level flight the throttle needed for
 * an airspeed should not jump. Compares the last seconds with a moving baseline, so that slow
 * changes (battery sag) don't count. Which check trips depends on who holds the throttle:
 * TECS adds throttle at the same airspeed; with a fixed stick the airspeed drops instead.
 */
export const throttleAirspeed: Detector = {
  id: 'throttleAirspeed',
  firmware: ['plane'],
  needsAirspeedSensor: true,
  settings: [
    { key: 'throttleRise', default: 25, min: 5, max: 80, step: 1, unit: '%' },
    { key: 'airspeedDrop', default: 3, min: 1, max: 20, step: 0.5, unit: 'm/s' },
    { key: 'hold', default: 10, min: 2, max: 60, step: 1, unit: 's' },
    { key: 'window', default: 10, min: 3, max: 30, step: 1, unit: 's' },
    { key: 'baseline', default: 120, min: 20, max: 300, step: 10, unit: 's' },
    { key: 'airspeedMatch', default: 1, min: 0.5, max: 5, step: 0.5, unit: 'm/s' },
    { key: 'throttleMatch', default: 5, min: 1, max: 20, step: 1, unit: '%' },
    { key: 'maxClimb', default: 0.5, min: 0.2, max: 3, step: 0.1, unit: 'm/s' },
    { key: 'maxRoll', default: 15, min: 5, max: 45, step: 1, unit: '°' },
  ],

  evaluate({ recent, baseline, cfg, ctx, active }): Verdict {
    const span = recent.length > 1 ? (recent[recent.length - 1].t - recent[0].t) / 1000 : 0;
    if (recent.length < 4 || span < cfg.window * 0.8) return 'unknown';
    const { mode } = recent[0];
    const tecs = TECS_MODES.has(mode);
    if (!tecs && !MANUAL_THROTTLE_MODES.has(mode)) return 'unknown';

    const throttle = med(recent, 'throttle');
    const airspeed = med(recent, 'airspeed');
    const accel = acceleration(recent);

    // Full throttle and still sinking: TECS is giving up height to keep flying speed. This can't
    // use the level-flight filter below, which excludes exactly this.
    const thrMax = ctx.param('THR_MAX');
    if (tecs && thrMax !== undefined && thrMax > MIN_THROTTLE) {
      const climb = med(recent, 'climb');
      const lost = recent[0].altRel - recent[recent.length - 1].altRel;
      if (recent.every((s) => s.throttle >= thrMax - 3 && Math.abs(s.roll) < MAX_ROLL_SINKING)
        && climb <= -cfg.maxClimb && lost >= cfg.maxClimb * span * 0.7 && accel < ACCELERATING) {
        return { code: 'saturated', level: 'critical', immediate: true, values: { throttle, airspeed, sink: -climb } };
      }
    }

    const now = levelFlight(recent, cfg.maxClimb, cfg.maxRoll);
    if (now.length < recent.length * 0.8 || accel > ACCELERATING) return 'unknown';

    // A quarter of the baseline window has to be comparable flight
    const enough = (cfg.baseline / 4) * ((recent.length - 1) / span);
    const base = levelFlight(baseline, cfg.maxClimb, cfg.maxRoll);
    const k = active ? CLEAR_RATIO : 1;

    // One-sided matches: after a large loss of thrust the throttle goes up and the airspeed still
    // drops, so "same airspeed" also means faster, and "same throttle" also means less.
    const sameSpeed = base.filter((s) => s.airspeed >= airspeed - cfg.airspeedMatch);
    if (sameSpeed.length >= enough) {
      const was = med(sameSpeed, 'throttle');
      if (throttle - was >= cfg.throttleRise * k) {
        return { code: 'throttleUp', values: { throttle, airspeed, baseline: was, change: throttle - was } };
      }
    }
    const sameThrottle = base.filter((s) => s.throttle <= throttle + cfg.throttleMatch);
    if (sameThrottle.length >= enough) {
      const was = med(sameThrottle, 'airspeed');
      if (was - airspeed >= cfg.airspeedDrop * k) {
        return { code: 'airspeedDown', values: { throttle, airspeed, baseline: was, change: was - airspeed } };
      }
    }
    return sameSpeed.length >= enough || sameThrottle.length >= enough ? 'ok' : 'unknown';
  },
};
