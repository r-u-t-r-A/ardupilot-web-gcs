import { defineStore } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import { MAV_RESULT } from '@gcs/mavlink';
import {
  calibratedAxis, detectInput, JOY_LIMITS, JoystickCalibrator, joystickIssues, JoystickMapper, missingInputs, modeName, sanitizeJoystickMapping, takeoverRisks,
  type AxisProgress, type CalibrationResult, type CalibrationStep, type JoystickCommand, type JoystickInput, type JoystickMapping, type TakeoverRisk,
} from '@gcs/vehicle';
import { i18n } from '../i18n/index.ts';
import { speak, spoken } from '../speech.ts';
import { useLinkStore } from './link.ts';
import { useParamsStore } from './params.ts';
import { errorText } from '../i18n/errors.ts';

const KEY = 'gcs.joystick.v1';
const POLL_MS = 20;
/** The screen is redrawn less often than the sticks are read. */
const SHOW_EVERY = 3;
/** A longer pause between two readings means the page or the computer was stopped. */
const MAX_PAUSE_MS = 500;
/** The vehicle must report what we sent within this time, or something else controls the channel. */
const ECHO_MS = 1500;
/** Of this many reports of the vehicle, so many may differ from what we sent: more, and two sources take turns. */
const ECHO_REPORTS = 16;
const ECHO_WRONG = 4;
/** Link round trip that is worth a warning, and that is too long to start flying with. */
const DELAY_WARN_MS = 300;
const DELAY_MAX_MS = 1000;

export type LostReason = 'unplugged' | 'hidden' | 'stale' | 'disconnected' | 'inputs';
export interface CalibrationView {
  step: CalibrationStep;
  centreOnly: boolean;
  measuring: boolean;
  disturbed: boolean;
  axes: AxisProgress[];
  result?: CalibrationResult;
}
export interface JoystickDevice {
  index: number;
  id: string;
  standard: boolean;
}

/**
 * Reads the joystick, maps it to RC channels and feeds the link worker, which sends them (and
 * releases control if the feed stops). App-wide, so control goes on in every view; but never
 * while the page is hidden: the browser then keeps returning the last stick positions.
 */
export const useJoystickStore = defineStore('joystick', () => {
  const link = useLinkStore();
  const ps = useParamsStore();
  const { t } = i18n.global;

  let saved: { rate?: unknown; devices?: unknown; only?: unknown } = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    /* corrupt settings: defaults */
  }
  const rate = ref(typeof saved.rate === 'number' && saved.rate >= JOY_LIMITS.rate.min && saved.rate <= JOY_LIMITS.rate.max ? saved.rate : 20);
  /** There is no RC transmitter besides this joystick: stricter checks before flying. */
  const only = ref(saved.only === true);
  const profiles = ref<Record<string, JoystickMapping>>(
    Object.fromEntries(Object.entries(saved.devices && typeof saved.devices === 'object' ? saved.devices : {}).map(([id, m]) => [id, sanitizeJoystickMapping(m)])),
  );
  watch([rate, profiles, only], () => localStorage.setItem(KEY, JSON.stringify({ rate: rate.value, devices: profiles.value, only: only.value })), { deep: true });

  const devices = shallowRef<JoystickDevice[]>([]);
  const selected = ref<number>();
  const device = computed(() => devices.value.find((d) => d.index === selected.value));
  const mapping = computed(() => (device.value && profiles.value[device.value.id]) || sanitizeJoystickMapping());
  const setMapping = (m: JoystickMapping) => {
    if (device.value && !locked()) profiles.value = { ...profiles.value, [device.value.id]: sanitizeJoystickMapping(JSON.parse(JSON.stringify(m))) };
  };

  const input = shallowRef<JoystickInput>({ axes: [], buttons: [] });
  /** Mapped channel values, µs; 0 = not used. */
  const output = shallowRef<number[]>([]);
  const active = ref(false);
  /** Set while control is being taken; cleared by anything that must stop it. */
  let starting: symbol | undefined;
  /** The device in control (or shown in the take-over dialog): never fall over to another one. */
  let held: JoystickDevice | undefined;
  const locked = () => active.value || !!starting;
  const lost = ref<LostReason>();
  const lastCommand = ref<{ ok: boolean; text: string }>();
  const notFollowed = ref<number[]>([]);

  const param = (n: string) => ps.params.get(n)?.value;
  const issues = computed(() => joystickIssues(param, undefined, only.value));
  const mapped = computed(() => mapping.value.channels.some(Boolean));

  const mapper = new JoystickMapper();
  let configured: JoystickMapping | undefined;
  function useMapping() {
    if (configured === mapping.value) return;
    configured = mapping.value;
    mapper.configure(configured);
  }

  // ---- reading the device ---------------------------------------------------------

  let detecting: { from: JoystickInput; done: (r: { type: 'axis' | 'button'; index: number }) => void } | undefined;
  let viewers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let polls = 0;
  let lastPoll = 0;

  /** As the device reports them, before calibration. */
  let raw: number[] = [];

  function read(): JoystickInput | undefined {
    const pads = [...(navigator.getGamepads?.() ?? [])].filter((p): p is Gamepad => !!p?.connected);
    if (pads.length !== devices.value.length || pads.some((p, i) => p.index !== devices.value[i].index || p.id !== devices.value[i].id)) {
      devices.value = pads.map((p) => ({ index: p.index, id: p.id, standard: p.mapping === 'standard' }));
    }
    if (!held && !device.value) selected.value = devices.value[0]?.index;
    const pad = pads.find((p) => (held ? p.index === held.index && p.id === held.id : p.index === selected.value));
    if (!pad) return undefined;
    raw = [...pad.axes];
    const cal = mapping.value.calibration;
    return { axes: raw.map((v, i) => calibratedAxis(v, cal[i])), buttons: pad.buttons.map((b) => b.pressed || b.value > 0.5) };
  }

  function poll() {
    const pause = Date.now() - lastPoll;
    lastPoll = Date.now();
    if (document.visibilityState === 'hidden') return lose('hidden');
    if (active.value && link.connection !== 'connected') return lose('disconnected');
    if (active.value && pause > MAX_PAUSE_MS) return lose('stale');
    const now = read();
    if (!now) {
      if (polls++ % SHOW_EVERY === 0) {
        input.value = { axes: [], buttons: [] };
        output.value = [];
      }
      cancelCalibration();
      return lose('unplugged');
    }
    if (active.value && missingInputs(mapping.value, now).length) return lose('inputs');
    useMapping();
    const us = mapper.channels(now, param);
    if (active.value) {
      link.sendJoystick(us);
      for (const c of mapper.commands(performance.now(), now, link.vehicle?.firmware ?? 'unknown')) void runCommand(c);
      history.push({ t: performance.now(), us });
      while (history[0].t < performance.now() - ECHO_MS) history.shift();
    }
    if (detecting) {
      const d = detectInput(detecting.from, now);
      if (d) {
        const { done } = detecting;
        detecting = undefined;
        done(d);
      }
    }
    if (calibrator) {
      calibrator.add(performance.now(), raw);
      if (calibrator.result) setMapping({ ...mapping.value, calibration: calibrator.result.axes });
      if (calibrator.result || polls % SHOW_EVERY === 0) showCalibration();
      if (calibrator.result) calibrator = undefined;
    }
    if (viewers && polls++ % SHOW_EVERY === 0) {
      input.value = now;
      output.value = us;
    }
  }
  function updateTimer() {
    const needed = viewers > 0 || active.value;
    if (needed) timer ??= setInterval(poll, POLL_MS);
    else {
      clearInterval(timer);
      timer = undefined;
    }
  }
  /** The Joystick screen is open: show live values. Returns a function that ends it. */
  function view(): () => void {
    viewers++;
    updateTimer();
    return () => {
      viewers--;
      detecting = undefined;
      if (!viewers) cancelCalibration();
      updateTimer();
    };
  }

  // ---- calibrating the device -----------------------------------------------------

  let calibrator: JoystickCalibrator | undefined;
  /** Shown until the user closes it; `result` is set when it is done and saved. */
  const calibration = shallowRef<CalibrationView>();
  function showCalibration() {
    const c = calibrator!;
    calibration.value = { step: c.step, centreOnly: c.centreOnly, measuring: c.measuring, disturbed: c.disturbed, axes: c.axes, result: c.result };
  }
  /** Never while in control: the sticks would change their meaning. */
  function calibrate(centreOnly = false) {
    if (locked() || held || !device.value) return;
    detecting = undefined;
    calibrator = new JoystickCalibrator(mapping.value.calibration, centreOnly);
    showCalibration();
  }
  function calibrateNext() {
    calibrator?.next();
    if (calibrator) showCalibration();
  }
  function cancelCalibration() {
    calibrator = undefined;
    calibration.value = undefined;
  }
  const resetCalibration = () => setMapping({ ...mapping.value, calibration: [] });
  watch(selected, cancelCalibration);
  const calibrating = computed(() => !!calibration.value && !calibration.value.result);

  function detect(done: (r: { type: 'axis' | 'button'; index: number }) => void): () => void {
    detecting = { from: read() ?? input.value, done };
    return () => (detecting = undefined);
  }

  // ---- control --------------------------------------------------------------------

  const throttleChannel = computed(() => param('RCMAP_THROTTLE') || 3);
  const risksOf = (us: number[]): TakeoverRisk[] => {
    const v = link.vehicle;
    if (!v) return [];
    const r = takeoverRisks(us, v.rc.channels, v.armed, param);
    // Only a hint: without a receiver ArduPilot goes on reporting the last values after a release,
    // so our own earlier ones look the same. Real competition shows in `notFollowed`.
    if (only.value && !v.armed && v.rc.channels.some(Boolean)) r.push({ kind: 'foreign', channel: 0, block: false });
    return r;
  };
  const delay = computed(() => link.snapshot?.delayMs);
  const slow = computed(() => (delay.value ?? 0) > DELAY_WARN_MS);
  /** Reasons not to start a flight. Never applied in the air: there, poor control beats none. */
  const grounded = computed<'failsafe' | 'delay' | undefined>(() => {
    if (!link.vehicle || link.vehicle.armed) return undefined;
    if (only.value && issues.value.some((i) => i.id === 'failsafeOff')) return 'failsafe';
    return (delay.value ?? 0) > DELAY_MAX_MS ? 'delay' : undefined;
  });
  /** What would change on the vehicle if control were taken now. */
  const risks = computed(() => risksOf(output.value));
  const missing = computed(() => (device.value ? missingInputs(mapping.value, input.value) : []));
  const canTake = computed(() => !active.value && link.connection === 'connected' && link.snapshot?.status === 'connected' && ps.state === 'ready' && !!device.value && mapped.value && !missing.value.length && !issues.value.some((i) => i.level === 'error') && !grounded.value && !calibrating.value);

  /** The take-over dialog opens: what it shows is for this device only. */
  function prepare() {
    held = device.value;
  }
  function cancelPrepare() {
    if (!locked()) held = undefined;
  }
  /** Take control. `consent`: the user accepted the risks that don't block it. */
  async function take(consent = false): Promise<void> {
    if (locked() || !held) return;
    const now = read();
    if (!canTake.value || !now || document.visibilityState === 'hidden' || missingInputs(mapping.value, now).length) return;
    useMapping();
    const us = mapper.channels(now, param);
    if (risksOf(us).some((r) => r.block || !consent)) return;
    const session = (starting = Symbol());
    mapper.begin(now);
    history = [];
    lost.value = lastCommand.value = undefined;
    notFollowed.value = [];
    try {
      await link.call('joystickStart', us, rate.value);
    } catch (e) {
      if (starting === session) end();
      throw e;
    }
    // Something ended it meanwhile (hidden, disconnected, released): the worker must not go on
    if (starting !== session) {
      if (!locked()) await link.call('joystickStop').catch(() => undefined);
      return;
    }
    starting = undefined;
    lastPoll = Date.now();
    active.value = true;
    updateTimer();
  }
  /** Hand control back, on request. */
  async function release(): Promise<void> {
    if (!locked()) return;
    end();
    await link.call('joystickStop').catch(() => undefined);
  }
  function end() {
    active.value = false;
    starting = held = undefined;
    notFollowed.value = [];
    updateTimer();
  }
  function lose(reason: LostReason) {
    if (!locked()) return;
    void release();
    lost.value = reason;
    speak(spoken('joystick.say.lost'), 'alert');
  }
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && lose('hidden'));
  window.addEventListener('pagehide', () => void release());
  watch(() => link.connection, (c) => c !== 'connected' && lose('disconnected'));

  async function runCommand(c: JoystickCommand) {
    const what = c.type === 'mode' ? modeName(c.firmware, c.mode) : t(`joystick.do.${c.type}`);
    try {
      const r = await link.call('joystickCommand', c);
      const ok = r === MAV_RESULT.MAV_RESULT_ACCEPTED;
      lastCommand.value = { ok, text: ok ? t('flight.done', { what }) : t('flight.refused', { what, result: (MAV_RESULT[r] ?? String(r)).replace('MAV_RESULT_', '') }) };
    } catch (e) {
      lastCommand.value = { ok: false, text: `${what}: ${errorText(e)}` };
    }
  }

  // Does the vehicle use what we send? Its report must match something sent in the last ECHO_MS.
  let history: { t: number; us: number[] }[] = [];
  let offSince: number[] = [];
  let wrong: boolean[][] = [];
  watch(() => link.vehicle?.rc, (rc) => {
    if (!active.value || !rc || history.length < 2 || history.at(-1)!.t - history[0].t < ECHO_MS * 0.8) {
      offSince = [];
      wrong = [];
      return;
    }
    const now = performance.now();
    const bad = history.at(-1)!.us.flatMap((us, i) => {
      if (!us) return [];
      const sent = history.map((h) => h.us[i]);
      const seen = rc.channels[i] ?? 0;
      const same = seen >= Math.min(...sent) - 10 && seen <= Math.max(...sent) + 10;
      if (same) offSince[i] = 0;
      else offSince[i] ||= now;
      const w = (wrong[i] = [...(wrong[i] ?? []), !same].slice(-ECHO_REPORTS));
      return (offSince[i] && now - offSince[i] > ECHO_MS) || w.filter(Boolean).length >= ECHO_WRONG ? [i + 1] : [];
    });
    if (bad.join() !== notFollowed.value.join()) notFollowed.value = bad;
  });

  return {
    rate, only, delay, slow, grounded, devices, selected, device, mapping, setMapping, input, output, active, lost, lastCommand, notFollowed, issues, mapped,
    throttleChannel, risks, missing, canTake, prepare, cancelPrepare, take, release, onStale: () => lose('stale'), view, detect,
    calibration, calibrating, calibrate, calibrateNext, cancelCalibration, resetCalibration,
  };
});
