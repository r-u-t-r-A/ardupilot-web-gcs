import type { MessageMap } from '@gcs/mavlink';
import type { GcsLink } from './link.ts';
import { sanitizeAxisCalibration, type AxisCalibration } from './joystick-cal.ts';
import type { Firmware } from './modes.ts';

/**
 * Joystick, gamepad or RC transmitter (USB joystick mode) control over telemetry with
 * RC_CHANNELS_OVERRIDE, like Mission Planner's Joystick screen. No DOM here: the page reads the
 * device and runs the mapper, the link worker runs the sender.
 */
export const JOY_CHANNELS = 16; // ArduPilot ignores overrides of 17 and 18

export interface JoystickInput {
  /** -1..1 */
  axes: number[];
  buttons: boolean[];
}

/**
 * What drives an RC channel.
 * - switch: position 0 = no button on, position n = nth button on (1 button: 2 positions, 2 buttons: 3).
 * - button: a push button; toggle and step remember their position.
 */
export type ChannelSource =
  | { type: 'axis'; axis: number; invert: boolean; /** % */ deadband: number; /** % */ expo: number }
  | { type: 'switch'; buttons: number[]; values: number[] }
  | { type: 'button'; button: number; mode: 'momentary' | 'step'; values: number[] };

/** `pos`: for buttons as in a switch; for an axis 0 = low end, 1 = middle, 2 = high end. */
export type ActionTrigger = { type: 'switch'; buttons: number[]; pos: number } | { type: 'axis'; axis: number; pos: number };
export type JoystickCommand = { type: 'mode'; firmware: Firmware; mode: number } | { type: 'arm' } | { type: 'disarm' };
export interface JoystickAction {
  when: ActionTrigger;
  do: JoystickCommand;
}

export interface JoystickMapping {
  /** Index 0 = channel 1; null = not used, the channel stays with the RC receiver. */
  channels: (ChannelSource | null)[];
  actions: JoystickAction[];
  /** By axis of the device; null or missing = used as reported. Belongs to the device, not to the mapping: presets keep it. */
  calibration: (AxisCalibration | null)[];
}

export const JOY_LIMITS = {
  deadband: { min: 0, max: 50, step: 1 },
  expo: { min: 0, max: 100, step: 5 },
  value: { min: 800, max: 2200, step: 1 },
  rate: { min: 5, max: 50, step: 5 },
} as const;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const isIndex = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 128;
const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const num = (x: unknown, d: number, l: { min: number; max: number }) => (typeof x === 'number' && Number.isFinite(x) ? clamp(x, l.min, l.max) : d);

export const newAxis = (axis: number, invert = false): ChannelSource => ({ type: 'axis', axis, invert, deadband: 0, expo: 0 });
export const newSwitch = (...buttons: number[]): ChannelSource => ({ type: 'switch', buttons, values: buttons.length > 1 ? [1500, 1000, 2000] : [1000, 2000] });

function sanitizeSource(raw: unknown): ChannelSource | null {
  const s = obj(raw);
  const values = (n: number) => {
    const v = Array.isArray(s.values) ? s.values : [];
    return Array.from({ length: n }, (_, i) => num(v[i], n === 2 ? [1000, 2000][i] : [1000, 1500, 2000][i], JOY_LIMITS.value));
  };
  if (s.type === 'axis' && isIndex(s.axis)) {
    return { type: 'axis', axis: s.axis, invert: s.invert === true, deadband: num(s.deadband, 0, JOY_LIMITS.deadband), expo: num(s.expo, 0, JOY_LIMITS.expo) };
  }
  if (s.type === 'switch' && Array.isArray(s.buttons) && [1, 2].includes(s.buttons.length) && s.buttons.every(isIndex)) {
    return { type: 'switch', buttons: [...s.buttons], values: values(s.buttons.length + 1) };
  }
  if (s.type === 'button' && isIndex(s.button)) {
    const step = s.mode === 'step';
    return { type: 'button', button: s.button, mode: step ? 'step' : 'momentary', values: values(step && Array.isArray(s.values) && s.values.length === 3 ? 3 : 2) };
  }
  return null;
}

function sanitizeAction(raw: unknown): JoystickAction[] {
  const w = obj(obj(raw).when);
  const d = obj(obj(raw).do);
  let when: ActionTrigger;
  if (w.type === 'axis' && isIndex(w.axis) && [0, 1, 2].includes(w.pos as number)) when = { type: 'axis', axis: w.axis, pos: w.pos as number };
  else if (w.type === 'switch' && Array.isArray(w.buttons) && [1, 2].includes(w.buttons.length) && w.buttons.every(isIndex) && isIndex(w.pos) && w.pos <= w.buttons.length) {
    when = { type: 'switch', buttons: [...w.buttons], pos: w.pos };
  } else return [];
  if (d.type === 'arm' || d.type === 'disarm') return [{ when, do: { type: d.type } }];
  if (d.type === 'mode' && typeof d.firmware === 'string' && Number.isInteger(d.mode)) return [{ when, do: { type: 'mode', firmware: d.firmware as Firmware, mode: d.mode as number } }];
  return [];
}

export function sanitizeJoystickMapping(raw?: unknown): JoystickMapping {
  const s = obj(raw);
  const ch = Array.isArray(s.channels) ? s.channels : [];
  return {
    channels: Array.from({ length: JOY_CHANNELS }, (_, i) => sanitizeSource(ch[i])),
    actions: Array.isArray(s.actions) ? s.actions.flatMap(sanitizeAction) : [],
    calibration: Array.isArray(s.calibration) ? s.calibration.slice(0, 128).map(sanitizeAxisCalibration) : [],
  };
}

export type ParamLookup = (name: string) => number | undefined;

/** An EdgeTX/OpenTX radio sends channels 1-8 as axes and the following ones as buttons. */
export function transmitterPreset(axes: number, buttons: number): JoystickMapping {
  const m = sanitizeJoystickMapping();
  for (let i = 0; i < Math.min(8, axes); i++) m.channels[i] = newAxis(i);
  for (let i = 0; i < Math.min(8, buttons); i++) m.channels[8 + i] = newSwitch(i);
  return m;
}
/** Standard gamepad, mode 2: left stick throttle and yaw, right stick pitch and roll. */
export function gamepadPreset(param: ParamLookup): JoystickMapping {
  const m = sanitizeJoystickMapping();
  const set = (name: string, d: number, s: ChannelSource) => (m.channels[(param(name) || d) - 1] = s);
  set('RCMAP_ROLL', 1, newAxis(2));
  set('RCMAP_PITCH', 2, newAxis(3));
  set('RCMAP_THROTTLE', 3, newAxis(1, true)); // gamepads report "up" as -1
  set('RCMAP_YAW', 4, newAxis(0));
  return m;
}

const switchPos = (buttons: number[], input: JoystickInput) => {
  const i = buttons.findIndex((b) => input.buttons[b]);
  return i + 1;
};
const axisPos = (v: number) => (v < -0.5 ? 0 : v > 0.5 ? 2 : 1);

/** Turns device input into channel values and commands. Holds the position of toggle and step buttons. */
export class JoystickMapper {
  private m = sanitizeJoystickMapping();
  private steps = new Map<number, { pos: number; down: boolean }>();
  private triggers: { on: boolean; since: number; fired: boolean }[] = [];

  configure(mapping: unknown): void {
    this.m = sanitizeJoystickMapping(mapping);
    this.steps.clear();
    this.triggers = [];
  }

  /** µs per channel, 0 = not used. Scaled to the vehicle's radio calibration (RCn_MIN/TRIM/MAX). */
  channels(input: JoystickInput, param: ParamLookup): number[] {
    const throttle = param('RCMAP_THROTTLE') || 3;
    return this.m.channels.map((s, i) => {
      if (!s) return 0;
      if (s.type === 'switch') return s.values[switchPos(s.buttons, input)];
      if (s.type === 'button') {
        const down = !!input.buttons[s.button];
        if (s.mode === 'momentary') return s.values[down ? 1 : 0];
        const st = this.steps.get(i) ?? { pos: 0, down }; // already held at the start: not a press
        if (down && !st.down) st.pos = (st.pos + 1) % s.values.length;
        st.down = down;
        this.steps.set(i, st);
        return s.values[st.pos];
      }
      let v = clamp(input.axes[s.axis] ?? 0, -1, 1);
      if (s.invert) v = -v;
      let min = param(`RC${i + 1}_MIN`) ?? 1000;
      let max = param(`RC${i + 1}_MAX`) ?? 2000;
      if (!(max - min >= 100)) [min, max] = [1000, 2000];
      // The throttle's trim is its low end, not a centre
      if (i + 1 === throttle) return Math.round(min + ((v + 1) / 2) * (max - min));
      const db = s.deadband / 100;
      v = Math.abs(v) <= db ? 0 : (Math.sign(v) * (Math.abs(v) - db)) / (1 - db);
      const e = s.expo / 100;
      v = (1 - e) * v + e * v ** 3;
      const trim = clamp(param(`RC${i + 1}_TRIM`) ?? (min + max) / 2, min, max);
      return Math.round(v < 0 ? trim + v * (trim - min) : trim + v * (max - trim));
    });
  }

  /** Control starts: whatever is switched on now is the starting position, not a command. */
  begin(input: JoystickInput): void {
    this.triggers = this.m.actions.map((a) => {
      const on = this.matches(a.when, input);
      return { on, since: 0, fired: on };
    });
  }

  /** Commands triggered since the last call. Call begin() first, then this regularly. */
  commands(t: number, input: JoystickInput, firmware: Firmware): JoystickCommand[] {
    const out: JoystickCommand[] = [];
    this.triggers.forEach((st, i) => {
      const a = this.m.actions[i];
      const on = this.matches(a.when, input);
      if (on && !st.on) Object.assign(st, { since: t, fired: false });
      st.on = on;
      if (!on || st.fired || t - st.since < holdMs(a)) return;
      st.fired = true;
      if (a.do.type !== 'mode' || a.do.firmware === firmware) out.push(a.do); // mode numbers differ between vehicles
    });
    return out;
  }

  private matches(w: ActionTrigger, input: JoystickInput): boolean {
    return w.type === 'axis' ? axisPos(input.axes[w.axis] ?? 0) === w.pos : switchPos(w.buttons, input) === w.pos;
  }
}

/** Arming must be deliberate. Other positions settle first: a 3-position switch passes its middle. */
export const ARM_HOLD_MS = 1000;
const SETTLE_MS = 200;
const holdMs = (a: JoystickAction) => (a.do.type === 'arm' ? ARM_HOLD_MS : a.when.type === 'switch' && a.when.pos > 0 ? 0 : SETTLE_MS);

export interface JoystickIssue {
  id: 'gcsId' | 'ignored' | 'clearedByRc' | 'timeoutZero' | 'timeoutNever' | 'failsafeOff' | 'gcsFailsafeOff' | 'enableSwitch';
  /** error: overrides will not work, or not end */
  level: 'error' | 'warn' | 'info';
  param: string;
  value: number;
}

/**
 * Vehicle settings that stop joystick control from working or from failing safely.
 * @param only there is no RC transmitter: nobody can take over when the joystick is lost
 */
export function joystickIssues(param: ParamLookup, gcsId = 255, only = false): JoystickIssue[] {
  const out: JoystickIssue[] = [];
  const add = (id: JoystickIssue['id'], level: JoystickIssue['level'], name: string) => out.push({ id, level, param: name, value: param(name)! });
  const idName = param('MAV_GCS_SYSID') !== undefined ? 'MAV_GCS_SYSID' : 'SYSID_MYGCS'; // 4.7+, older
  const low = param(idName);
  const high = param('MAV_GCS_SYSID_HI') ?? 0;
  if (low !== undefined && !(high > low ? gcsId >= low && gcsId <= high : gcsId === low)) add('gcsId', 'error', idName);
  if ((param('RC_OPTIONS') ?? 0) & 2) add('ignored', 'error', 'RC_OPTIONS');
  if ((param('RC_OPTIONS') ?? 0) & 16384) add('clearedByRc', 'warn', 'RC_OPTIONS');
  const timeout = param('RC_OVERRIDE_TIME');
  if (timeout === 0) add('timeoutZero', 'error', 'RC_OVERRIDE_TIME');
  if (timeout !== undefined && timeout < 0) add('timeoutNever', 'error', 'RC_OVERRIDE_TIME');
  if (param('FS_THR_ENABLE') === 0) add('failsafeOff', 'warn', 'FS_THR_ENABLE');
  const thr = param('THR_FAILSAFE'); // plane; 2 = detected, but no action
  if (thr === 0 || thr === 2) add('failsafeOff', 'warn', 'THR_FAILSAFE');
  if (only) for (const n of ['FS_GCS_ENABLE', 'FS_GCS_ENABL']) if (param(n) === 0) add('gcsFailsafeOff', 'warn', n); // copter, plane
  for (let n = 1; n <= JOY_CHANNELS; n++) if (param(`RC${n}_OPTION`) === 46) add('enableSwitch', 'info', `RC${n}_OPTION`);
  return out;
}

/** Mapped inputs the device does not have: they would read as centred, which is half throttle. */
export function missingInputs(m: JoystickMapping, input: JoystickInput): { type: 'axis' | 'button'; index: number }[] {
  const out = new Map<string, { type: 'axis' | 'button'; index: number }>();
  const need = (type: 'axis' | 'button', index: number) => {
    if (index >= (type === 'axis' ? input.axes : input.buttons).length) out.set(type + index, { type, index });
  };
  for (const s of [...m.channels, ...m.actions.map((a) => a.when)]) {
    if (s?.type === 'axis') need('axis', s.axis);
    else if (s?.type === 'switch') s.buttons.forEach((b) => need('button', b));
    else if (s?.type === 'button') need('button', s.button);
  }
  return [...out.values()];
}

/** Emergency stop, disarm, arm/disarm (three variants), arm/emergency stop, and 4.1's arm/disarm. */
const ARM_OPTIONS = new Set([31, 41, 81, 153, 154, 165]);
/** ArduPilot has two sets of thresholds for switch positions; both must agree. */
const auxPos = (us: number) => [1200, 1300, 1700, 1800].filter((x) => us > x).length;
const modePos = (us: number) => [1230, 1360, 1490, 1620, 1749].filter((x) => us > x).length;
const THROTTLE_GAP = 100;

export interface TakeoverRisk {
  /**
   * arm: may arm, disarm or stop the motors; switch: triggers a function or flight mode; sticks: see below.
   * foreign: RC comes from elsewhere, though there should be no transmitter (added by the page).
   */
  kind: 'throttle' | 'switch' | 'arm' | 'sticks' | 'foreign';
  /** 1-based; 0 for `sticks` and `foreign` */
  channel: number;
  /** Must be resolved first; the others need the user's consent. */
  block: boolean;
}
/**
 * What would change on the vehicle the moment these values replace its own. ArduPilot acts on the
 * new position of a switch channel, even in flight.
 */
export function takeoverRisks(us: number[], vehicle: number[], armed: boolean, param: ParamLookup): TakeoverRisk[] {
  const out: TakeoverRisk[] = [];
  const sticks = [['RCMAP_ROLL', 1], ['RCMAP_PITCH', 2], ['RCMAP_THROTTLE', 3], ['RCMAP_YAW', 4]] as const;
  // While any channel is overridden, ArduPilot does not notice that its RC receiver went silent:
  // the channels left to the receiver would freeze, without a failsafe.
  if (us.some(Boolean) && sticks.some(([n, d]) => !us[(param(n) || d) - 1])) out.push({ kind: 'sticks', channel: 0, block: false });
  const throttle = param('RCMAP_THROTTLE') || 3;
  const modeChannel = param('FLTMODE_CH') ?? param('MODE_CH');
  us.forEach((x, i) => {
    if (!x) return;
    const channel = i + 1;
    const now = vehicle[i] ?? 0;
    const option = param(`RC${channel}_OPTION`) ?? 0;
    if (channel === throttle && armed && (!now || Math.abs(now - x) > THROTTLE_GAP)) out.push({ kind: 'throttle', channel, block: false });
    if (ARM_OPTIONS.has(option)) {
      const safe = (now > 0 && auxPos(now) === auxPos(x)) || (!armed && auxPos(x) === 0 && !param(`RC${channel}_REVERSED`));
      if (!safe) out.push({ kind: 'arm', channel, block: true });
    } else if (channel === modeChannel ? !now || modePos(now) !== modePos(x) : option > 0 && (!now || auxPos(now) !== auxPos(x))) {
      out.push({ kind: 'switch', channel, block: false });
    }
  });
  return out;
}

const IGNORE = 65535;
/** @param release channels to hand back to the RC receiver (0 = channel 1) */
export function overrideFields(us: number[], release: ReadonlySet<number> = new Set()): Partial<MessageMap['RC_CHANNELS_OVERRIDE']> {
  const f: Record<string, number> = {};
  for (let i = 0; i < 18; i++) {
    // Channels 9+ came later and encode "ignore" and "release" differently
    const [ignore, free] = i < 8 ? [IGNORE, 0] : [0, IGNORE - 1];
    f[`chan${i + 1}_raw`] = us[i] ? us[i] : release.has(i) ? free : ignore;
  }
  return f;
}

/** No stick data from the page for this long: it is frozen or gone. */
const DEAD_MAN_MS = 500;
/** Round trip above which the radio is taken to be queueing: half, then a quarter of the rate. */
export const SLOW_MS = [500, 1000] as const;
const RELEASE_REPEATS = 5;
const RELEASE_GAP_MS = 100;

/** Sends the channel values at a steady rate, and hands control back when they stop coming. */
export class JoystickSender {
  active = false;
  private us: number[] = [];
  private at = 0;
  private used = new Set<number>();
  private timer?: ReturnType<typeof setInterval>;
  private ticks = 0;
  private maxSkip = 4;
  private released?: () => void;
  private commands = new AbortController();
  /** Free space in our own radio's transmit buffer, %. */
  private txbuf = 100;
  private off: () => void;

  constructor(private readonly link: GcsLink, private readonly onLost: () => void, private readonly now: () => number = Date.now) {
    this.off = link.on('RADIO_STATUS', (m) => (this.txbuf = m.data.txbuf));
  }

  start(us: number[], rateHz: number): void {
    if (!this.link.vehicle) throw new Error('No vehicle');
    this.halt();
    this.active = true;
    this.ticks = 0;
    this.at = this.now();
    this.commands = new AbortController();
    // Even when slowed down, stay well within the vehicle's timeout
    const timeout = this.link.params.params.get('RC_OVERRIDE_TIME')?.value ?? 3;
    this.maxSkip = Math.max(1, Math.floor((timeout * 1000) / 3 / (1000 / rateHz)));
    this.update(us);
    this.tick();
    this.timer = setInterval(() => this.tick(), 1000 / clamp(rateHz, JOY_LIMITS.rate.min, JOY_LIMITS.rate.max));
  }

  update(us: number[]): void {
    if (!this.active) return; // late data must not restart anything
    if (this.expired()) return this.lose(); // nor hide a gap (e.g. the computer slept)
    this.us = us.slice(0, JOY_CHANNELS);
    this.us.forEach((x, i) => x && this.used.add(i));
    this.at = this.now();
  }

  /** Flight mode, arm or disarm from the joystick. Mode and arm retries end with control; a disarm goes on. */
  command(c: JoystickCommand): Promise<number> {
    if (!this.active) return Promise.reject(new Error('Joystick control ended'));
    const { signal } = this.commands;
    if (c.type === 'mode') return this.link.setMode(c.mode, signal);
    return c.type === 'arm' ? this.link.arm(true, false, signal) : this.link.arm(false);
  }

  private expired = () => this.now() - this.at > DEAD_MAN_MS;
  private lose(): void {
    void this.release();
    this.onLost();
  }

  /** Hand every channel back at once. Repeated, as the message is not acknowledged; resolves after the last one. */
  release(): Promise<void> {
    if (!this.active) return Promise.resolve();
    this.halt();
    this.commands.abort();
    const done = new Promise<void>((resolve) => (this.released = resolve));
    let left = RELEASE_REPEATS;
    const send = () => {
      this.link.send('RC_CHANNELS_OVERRIDE', { ...this.link.target(), ...overrideFields([], this.used) });
      if (--left > 0) return;
      this.halt();
      this.used.clear();
    };
    this.timer = setInterval(send, RELEASE_GAP_MS);
    send();
    return done;
  }

  /** The link is closing: no more sending. */
  stop(): void {
    void this.release();
    this.halt();
    this.off();
  }

  private halt(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.active = false;
    this.released?.();
    this.released = undefined;
  }

  private tick(): void {
    if (this.expired()) return this.lose();
    // A radio whose buffer fills up would deliver the sticks later and later: send less instead
    // Not every radio reports its buffer: a growing delay shows the same
    const delay = this.link.delayMs() ?? 0;
    const every = Math.min(this.maxSkip, this.txbuf < 20 || delay > SLOW_MS[1] ? 4 : this.txbuf < 50 || delay > SLOW_MS[0] ? 2 : 1);
    if (this.ticks++ % every) return;
    this.link.send('RC_CHANNELS_OVERRIDE', { ...this.link.target(), ...overrideFields(this.us, this.used) }, { droppable: true });
  }
}

/** The axis moved or the button switched since `from`: how the user picks an input by using it. */
export function detectInput(from: JoystickInput, to: JoystickInput): { type: 'axis' | 'button'; index: number } | undefined {
  const button = to.buttons.findIndex((b, i) => b !== !!from.buttons[i]);
  if (button >= 0) return { type: 'button', index: button };
  const moved = to.axes.map((v, i) => Math.abs(v - (from.axes[i] ?? 0)));
  const axis = moved.indexOf(Math.max(...moved));
  return moved[axis] > 0.5 ? { type: 'axis', index: axis } : undefined;
}
