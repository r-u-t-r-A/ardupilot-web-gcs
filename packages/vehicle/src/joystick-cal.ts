/** Calibration of a joystick's own axes: where a stick rests, and how far it goes. No DOM here. */
export interface AxisCalibration {
  /** As the device reports them, about -1..1 */
  min: number;
  centre: number;
  max: number;
  /** A stick never returns to exactly the same place: this close to the centre counts as centred. */
  rest: number;
}

const MAX_REST = 0.2;
/** Each side needs some travel, or a small movement would become a full one. */
const MIN_SIDE = 0.2;

export function sanitizeAxisCalibration(raw: unknown): AxisCalibration | null {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<keyof AxisCalibration, unknown>;
  const ok = [c.min, c.centre, c.max, c.rest].every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 2);
  if (!ok) return null;
  const { min, centre, max, rest } = c as AxisCalibration;
  return rest >= 0 && rest <= MAX_REST && centre - min - rest >= MIN_SIDE && max - centre - rest >= MIN_SIDE ? { min, centre, max, rest } : null;
}

/** -1..1, 0 at rest, without a jump where the resting zone ends. */
export function calibratedAxis(v: number, c: AxisCalibration | null | undefined): number {
  if (!c) return v;
  const d = v - c.centre;
  const beyond = Math.abs(d) - c.rest;
  if (!(beyond > 0)) return 0;
  return Math.sign(d) * Math.min(1, beyond / ((d < 0 ? c.centre - c.min : c.max - c.centre) - c.rest));
}

const STILL_MS = 1000;
/** More movement than this within STILL_MS: somebody holds the stick. */
const STILL = 0.06;
const MARGIN = 0.02;
/** An axis that rests in two places further apart than this has no spring (throttle, slider, knob). */
const SPRING = 0.2;
/** Travel needed for an axis to count as moved. */
const MOVED = 0.8;
/** The last bit of travel is given up, so that the end is always reached. */
const TRIM = 0.02;

/** rest: let go; range: move everything to its ends; again: let go once more */
export type CalibrationStep = 'rest' | 'range' | 'again' | 'done';
export interface AxisProgress { now: number; min: number; max: number; moved: boolean }
export interface CalibrationResult {
  axes: (AxisCalibration | null)[];
  /** Left as they were: not moved. */
  unmoved: number[];
  /** Without a spring: centred in the middle of their travel. */
  free: number[];
}

/** The procedure, fed with every reading of the device. */
export class JoystickCalibrator {
  step: CalibrationStep = 'rest';
  /** Waiting for the sticks to lie still. */
  measuring = false;
  /** They moved while they should lie still. */
  disturbed = false;
  axes: AxisProgress[] = [];
  result?: CalibrationResult;
  private window: { t: number; axes: number[] }[] = [];
  private first: { at: number; noise: number }[] = [];

  /** @param centreOnly keeps the ends and measures the resting place alone */
  constructor(private readonly before: (AxisCalibration | null)[], readonly centreOnly = false) {}

  /** The user says that the current step's instruction is followed. */
  next(): void {
    if (this.step === 'range') this.step = 'again';
    else if (this.step !== 'done' && !this.measuring) {
      this.measuring = true;
      this.disturbed = false;
      this.window = [];
    }
  }

  add(t: number, axes: number[]): void {
    this.axes = axes.map((now, i) => {
      const a = this.axes[i];
      const ranging = this.step === 'range' && a;
      const min = ranging ? Math.min(a.min, now) : (a?.min ?? now);
      const max = ranging ? Math.max(a.max, now) : (a?.max ?? now);
      return { now, min, max, moved: max - min >= MOVED };
    });
    if (!this.measuring) return;
    this.window.push({ t, axes });
    while (t - this.window[0].t > STILL_MS) this.window.shift();
    const rest = axes.map((_, i) => {
      const v = this.window.map((w) => w.axes[i]);
      const lo = Math.min(...v);
      const hi = Math.max(...v);
      return { at: (lo + hi) / 2, noise: (hi - lo) / 2 };
    });
    if (rest.some((r) => r.noise * 2 > STILL)) {
      this.disturbed = true;
      this.window = [{ t, axes }];
      return;
    }
    if (t - this.window[0].t < STILL_MS * 0.9) return;
    this.measuring = false;
    this.disturbed = false;
    if (this.step === 'rest' && !this.centreOnly) {
      this.first = rest;
      this.axes = axes.map((now) => ({ now, min: now, max: now, moved: false }));
      this.step = 'range';
    } else {
      this.result = this.centreOnly ? this.centred(rest) : this.finish(rest);
      this.step = 'done';
    }
  }

  private centred(rest: { at: number; noise: number }[]): CalibrationResult {
    const free: number[] = [];
    const axes = rest.map((r, i) => {
      const b = this.before[i] ?? null;
      const c = sanitizeAxisCalibration({ min: b?.min ?? -1, max: b?.max ?? 1, centre: r.at, rest: Math.max(r.noise + MARGIN, b?.rest ?? 0) });
      // Far off: a throttle or a trigger, which has no centre to set
      if (c && Math.abs(r.at - (b?.centre ?? 0)) <= SPRING * 1.5) return c;
      free.push(i);
      return b;
    });
    return { axes, unmoved: [], free };
  }

  private finish(rest: { at: number; noise: number }[]): CalibrationResult {
    const unmoved: number[] = [];
    const free: number[] = [];
    const axes = rest.map((r, i) => {
      const a = this.axes[i];
      const f = this.first[i];
      if (!a.moved || !f) {
        unmoved.push(i);
        return this.before[i] ?? null;
      }
      const trim = (a.max - a.min) * TRIM;
      const min = a.min + trim;
      const max = a.max - trim;
      const apart = Math.abs(r.at - f.at);
      if (apart <= SPRING) {
        const c = sanitizeAxisCalibration({ min, max, centre: (r.at + f.at) / 2, rest: apart / 2 + Math.max(r.noise, f.noise) + MARGIN });
        if (c) return c;
      }
      free.push(i);
      return { min, max, centre: (min + max) / 2, rest: 0 };
    });
    return { axes, unmoved, free };
  }
}
