import type { Firmware } from '../modes.ts';

export type AlertLevel = 'warning' | 'critical';

/** One telemetry sample, taken at the VFR_HUD rate (4 Hz by default). */
export interface Sample {
  /** Milliseconds, any monotonic origin. */
  t: number;
  mode: number;
  armed: boolean;
  airspeed: number;
  groundspeed: number;
  climb: number;
  /** Percent. */
  throttle: number;
  altRel: number;
  /** Degrees. */
  roll: number;
  voltage: number;
  current: number;
}

export interface AlertContext {
  firmware: Firmware;
  /** An airspeed sensor is fitted and in use (otherwise the autopilot reports an estimate). */
  airspeedSensor: boolean;
  param(name: string): number | undefined;
}

/** What a detector sees: a code and numbers. The wording is the UI's (i18n). */
export interface Finding {
  code: string;
  /** Overrides the severity the user chose. */
  level?: AlertLevel;
  /** Raise now, without waiting for `hold`: the finding itself already covers the whole window. */
  immediate?: boolean;
  values: Record<string, number>;
}

/** 'unknown': this data can't tell (turning, climbing, too little history), which is not the same as fine. */
export type Verdict = Finding | 'ok' | 'unknown';

export interface NumberSetting {
  key: string;
  default: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}

export interface EvaluateInput {
  /** The last `window` seconds. */
  recent: readonly Sample[];
  /** The `baseline` seconds before that; frozen at the moment a deviation started. */
  baseline: readonly Sample[];
  /** The detector's settings by key. */
  cfg: Readonly<Record<string, number>>;
  ctx: AlertContext;
  /** This detector's alert is up: apply the (lower) threshold for clearing it. */
  active: boolean;
}

/**
 * A detector is a pure function over samples. `settings` must include `window`, `baseline` and
 * `hold` (seconds): the engine uses them to cut the buffer and to decide when an alert is raised.
 */
export interface Detector {
  id: string;
  firmware: readonly Firmware[];
  settings: readonly NumberSetting[];
  /** Needs an airspeed sensor: switched off without one unless the user turns it on. */
  needsAirspeedSensor?: boolean;
  evaluate(input: EvaluateInput): Verdict;
}

export interface DetectorSettings {
  /** auto: on, except where the detector would be unreliable (no airspeed sensor). */
  enabled: 'auto' | 'on' | 'off';
  severity: AlertLevel;
  voice: boolean;
  values: Record<string, number>;
}
export type AlertSettings = Record<string, DetectorSettings>;

export interface Alert {
  id: number;
  detector: string;
  code: string;
  level: AlertLevel;
  values: Record<string, number>;
  raised: number;
  cleared?: number;
  /** recovered: back to normal. reset: monitoring restarted (mode change, disarm, disconnect, switched off). */
  end?: 'recovered' | 'reset';
  acked: boolean;
  /** Based on an estimated airspeed. */
  reduced: boolean;
}

export interface AlertSnapshot {
  active: Alert[];
  /** Ended alerts, newest first. */
  recent: Alert[];
}
