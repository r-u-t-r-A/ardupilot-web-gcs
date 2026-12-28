import {
  MAV_CMD, MAV_DO_REPOSITION_FLAGS, MAV_FRAME, MAV_MODE_FLAG, MAV_RESULT, MAV_SEVERITY, PARACHUTE_ACTION, SCRIPTING_CMD,
} from '@gcs/mavlink';
import type { GcsLink } from './link.ts';
import { modeList, type Firmware } from './modes.ts';

/**
 * One-click vehicle actions: Mission Planner's Flight Data "Actions" tab (FlightData.cs:
 * the buttons plus the "Do Action" list, BUTactiondo_Click). The UI shows the ones the user picked.
 */
export type ActionGroup = 'flight' | 'mission' | 'payload' | 'system' | 'emergency';

export type ActionInput =
  | { kind: 'number'; default: number; min: number; max: number; step: number; unit?: string }
  | { kind: 'text'; maxLength: number };

export interface VehicleAction {
  id: string;
  group: ActionGroup;
  /** Ask before sending. */
  confirm?: boolean;
  /** Can crash the vehicle or destroy data: the UI marks it as such. */
  danger?: boolean;
  input?: ActionInput;
  /** Only these firmwares support it (default: all). */
  firmware?: Firmware[];
  /** Flight mode this action selects; offered only if the firmware has it. */
  mode?: string;
  /** Only makes sense in this arming state (ArduPilot refuses it otherwise). */
  when?: 'armed' | 'disarmed';
  /** Shown until the user chooses their own set. */
  shown?: boolean;
  /** Resolves with the vehicle's answer, or null if the message has no acknowledgement. */
  run(link: GcsLink, value?: number | string): Promise<MAV_RESULT | null>;
}

/** Actions that are a single COMMAND_LONG. */
const cmd = (command: MAV_CMD, ...params: number[]): VehicleAction['run'] => (link) => link.command(command, params);

function modeAction(id: string, mode: string): VehicleAction {
  return {
    id, mode, group: 'flight', shown: true,
    run: async (link) => {
      const m = modeList(link.vehicle?.firmware ?? 'unknown').find(([, name]) => name === mode);
      if (!m) throw new Error(`This vehicle has no ${mode} mode`);
      return link.setMode(m[0]);
    },
  };
}

/** MP toggles the safety switch with SET_MODE (safety flag + 0/1), which every ArduPilot version accepts. */
const safety = (on: boolean): VehicleAction['run'] => async (link) => {
  link.send('SET_MODE', {
    target_system: link.target().target_system, base_mode: MAV_MODE_FLAG.MAV_MODE_FLAG_SAFETY_ARMED, custom_mode: on ? 1 : 0,
  });
  return null;
};

const scripting = (c: SCRIPTING_CMD): VehicleAction['run'] => (link) =>
  link.command(MAV_CMD.MAV_CMD_SCRIPTING, [c], { frame: MAV_FRAME.MAV_FRAME_GLOBAL });

/** DO_SET_MISSION_CURRENT, or the older MISSION_SET_CURRENT message for firmware without it. */
async function setMissionCurrent(link: GcsLink, seq: number): Promise<MAV_RESULT> {
  const r = await link.command(MAV_CMD.MAV_CMD_DO_SET_MISSION_CURRENT, [seq]);
  if (r !== MAV_RESULT.MAV_RESULT_UNSUPPORTED) return r;
  // The answer is MISSION_CURRENT. Item 0 is home, so restarting may report item 1.
  const reply = link.waitFor('MISSION_CURRENT', 2000, (m) => m.data.seq === seq || (seq === 0 && m.data.seq === 1));
  link.send('MISSION_SET_CURRENT', { ...link.target(), seq });
  await reply;
  return MAV_RESULT.MAV_RESULT_ACCEPTED;
}

/**
 * Hold the current position in Guided at a new altitude above home. MP sends a mission item
 * with current = 3 instead, but Copter needs a full position (see MP's comment in setNewWPAlt).
 */
async function changeAltitude(link: GcsLink, alt: number): Promise<MAV_RESULT> {
  const v = link.vehicle;
  if (!v || v.gps.fixType < 3 || (v.position.lat === 0 && v.position.lon === 0)) throw new Error('No GPS position');
  return link.command(
    MAV_CMD.MAV_CMD_DO_REPOSITION,
    // default speed, switch to Guided, default radius, keep yaw
    [-1, MAV_DO_REPOSITION_FLAGS.MAV_DO_REPOSITION_FLAGS_CHANGE_MODE, 0, NaN, Math.round(v.position.lat * 1e7), Math.round(v.position.lon * 1e7), alt],
    { frame: MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT },
  );
}

export const VEHICLE_ACTIONS: readonly VehicleAction[] = [
  modeAction('auto', 'AUTO'),
  modeAction('loiter', 'LOITER'),
  modeAction('rtl', 'RTL'),
  {
    id: 'changeSpeed', group: 'flight', shown: true, firmware: ['copter', 'plane', 'rover'],
    input: { kind: 'number', default: 5, min: 0.5, max: 100, step: 0.5, unit: 'm/s' },
    run: (link, v) => link.command(MAV_CMD.MAV_CMD_DO_CHANGE_SPEED, [0, Number(v)]),
  },
  {
    id: 'changeAlt', group: 'flight', shown: true, confirm: true, when: 'armed', firmware: ['copter', 'plane'],
    input: { kind: 'number', default: 20, min: 1, max: 5000, step: 1, unit: 'm' },
    run: (link, v) => changeAltitude(link, Number(v)),
  },
  { id: 'abortLanding', group: 'flight', shown: true, firmware: ['plane'], run: cmd(MAV_CMD.MAV_CMD_DO_GO_AROUND) },

  { id: 'missionStart', group: 'mission', shown: true, confirm: true, run: cmd(MAV_CMD.MAV_CMD_MISSION_START) },
  { id: 'missionRestart', group: 'mission', shown: true, run: (link) => setMissionCurrent(link, 0) },
  {
    id: 'setWaypoint', group: 'mission', shown: true,
    input: { kind: 'number', default: 1, min: 1, max: 65534, step: 1 },
    run: (link, v) => setMissionCurrent(link, Number(v)),
  },

  { id: 'triggerCamera', group: 'payload', run: cmd(MAV_CMD.MAV_CMD_DO_DIGICAM_CONTROL, 0, 0, 0, 0, 1) },
  { id: 'adsbIdent', group: 'payload', confirm: true, run: cmd(MAV_CMD.MAV_CMD_DO_ADSB_OUT_IDENT) },
  { id: 'engineStart', group: 'payload', confirm: true, danger: true, run: cmd(MAV_CMD.MAV_CMD_DO_ENGINE_CONTROL, 1) },
  { id: 'engineStop', group: 'payload', confirm: true, danger: true, run: cmd(MAV_CMD.MAV_CMD_DO_ENGINE_CONTROL, 0) },

  {
    id: 'preflightCalibration', group: 'system', shown: true, confirm: true, when: 'disarmed',
    // Gyro on Copter only, plus barometer/airspeed, as in MP
    run: (link) => link.command(MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION, [link.vehicle?.firmware === 'copter' ? 1 : 0, 0, 1], { timeoutMs: 5000 }),
  },
  { id: 'reboot', group: 'system', shown: true, confirm: true, when: 'disarmed', run: (link) => link.reboot() },
  { id: 'batteryReset', group: 'system', confirm: true, run: cmd(MAV_CMD.MAV_CMD_BATTERY_RESET, 0xff, 100) },
  {
    id: 'sendMessage', group: 'system', input: { kind: 'text', maxLength: 50 },
    run: async (link, v) => {
      link.send('STATUSTEXT', { severity: MAV_SEVERITY.MAV_SEVERITY_NOTICE, text: String(v) });
      return null;
    },
  },
  {
    id: 'systemTime', group: 'system',
    run: async (link) => {
      link.send('SYSTEM_TIME', { time_unix_usec: BigInt(Date.now()) * 1000n, time_boot_ms: 0 });
      return null;
    },
  },
  { id: 'safetyOn', group: 'system', confirm: true, danger: true, run: safety(true) },
  { id: 'safetyOff', group: 'system', confirm: true, danger: true, run: safety(false) },
  { id: 'scriptingRestart', group: 'system', confirm: true, run: scripting(SCRIPTING_CMD.SCRIPTING_CMD_STOP_AND_RESTART) },
  { id: 'scriptingStop', group: 'system', confirm: true, run: scripting(SCRIPTING_CMD.SCRIPTING_CMD_STOP) },
  { id: 'highLatencyOn', group: 'system', confirm: true, run: cmd(MAV_CMD.MAV_CMD_CONTROL_HIGH_LATENCY, 1) },
  { id: 'highLatencyOff', group: 'system', confirm: true, run: cmd(MAV_CMD.MAV_CMD_CONTROL_HIGH_LATENCY, 0) },
  {
    id: 'massStorage', group: 'system', confirm: true, when: 'disarmed',
    run: (link) => link.command(MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, [5], { retries: 1 }),
  },
  {
    id: 'formatSd', group: 'system', confirm: true, danger: true, when: 'disarmed',
    // Never repeated: a lost answer must not format twice
    run: (link) => link.command(MAV_CMD.MAV_CMD_STORAGE_FORMAT, [1, 1], { frame: MAV_FRAME.MAV_FRAME_GLOBAL, retries: 0, timeoutMs: 10_000 }),
  },

  { id: 'parachute', group: 'emergency', confirm: true, danger: true, run: cmd(MAV_CMD.MAV_CMD_DO_PARACHUTE, PARACHUTE_ACTION.PARACHUTE_RELEASE) },
  { id: 'terminate', group: 'emergency', confirm: true, danger: true, run: cmd(MAV_CMD.MAV_CMD_DO_FLIGHTTERMINATION, 1) },
];

export const DEFAULT_ACTIONS: readonly string[] = VEHICLE_ACTIONS.filter((a) => a.shown).map((a) => a.id);

/** Whether this firmware can do the action at all (an unknown firmware is given everything but modes). */
export function actionSupported(a: VehicleAction, fw: Firmware): boolean {
  if (a.mode) return modeList(fw).some(([, name]) => name === a.mode);
  return fw === 'unknown' || !a.firmware || a.firmware.includes(fw);
}

/** Checks a value typed for an action; the same rules apply in the UI and before sending. */
export function actionValueOk(a: VehicleAction, value: unknown): boolean {
  const i = a.input;
  if (!i) return true;
  if (i.kind === 'text') return typeof value === 'string' && value.trim() !== '' && new TextEncoder().encode(value).length <= i.maxLength;
  return typeof value === 'number' && value >= i.min && value <= i.max && (i.step !== 1 || Number.isInteger(value));
}

export async function runAction(link: GcsLink, id: string, value?: number | string): Promise<MAV_RESULT | null> {
  const a = VEHICLE_ACTIONS.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown action ${id}`);
  if (!link.vehicle) throw new Error('No vehicle');
  if (!actionValueOk(a, value)) throw new Error(`Invalid value: ${value}`);
  return a.run(link, value);
}
