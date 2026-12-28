import type { AlertSettings, AlertSnapshot, CalloutSettings, CalState, JoystickCommand, LinkSnapshot, LogEntry, LogProgress, MissionProgress, Param, ParamEvent, Say, StatusText, WireMissionItem } from '@gcs/vehicle';
import type { BusNode, CanLog, CanParam, GetSetResponse, ParamValue, UpdateProgress } from '@gcs/dronecan';

export interface CanSnapshot {
  /** Bus being forwarded (1, 2), 0 = not running. */
  bus: number;
  frames: number;
  nodes: BusNode[];
  logs: CanLog[];
  crcErrors: number;
}

/** Calls the UI can make into the link worker. */
export interface LinkApi {
  arm(arm: boolean, force?: boolean): number;
  setMode(customMode: number): number;
  command(command: number, params: number[]): number;
  /** Run one of VEHICLE_ACTIONS; null = sent, but the message has no acknowledgement. */
  runAction(id: string, value?: number | string): number | null;
  /** Plain object (no Vue proxy). Kept across reconnects. */
  setAlertSettings(settings: AlertSettings): void;
  ackAlert(id: number): void;
  setCalloutSettings(settings: CalloutSettings): void;
  /** Take control with these channel values (µs, 0 = not used); keep them coming with 'joy' messages. */
  joystickStart(us: number[], rateHz: number): void;
  /** Resolves when the release has been sent several times. */
  joystickStop(): void;
  joystickCommand(c: JoystickCommand): number;
  refreshParams(): void;
  /** Resolves with the value the autopilot confirmed; rejects if it was not stored. */
  setParam(name: string, value: number): Param;
  reboot(): number;
  runPrearmChecks(): number;
  startAccel(): number;
  confirmAccelPosition(): void;
  resetAccel(): void;
  levelCal(): number;
  rebootToRomBootloader(): void;
  baroAirspeedCal(): number;
  startCompass(): number;
  acceptCompass(): number;
  cancelCompass(): number;
  motorTest(motor: number, throttlePct: number, seconds: number, count?: number): number;
  /** Temporarily raise a telemetry stream rate (e.g. RC_CHANNELS during radio calibration). */
  setStreamRate(stream: number, hz: number): void;
  /** Re-read named parameters from the vehicle (replies arrive as 'changed' events). */
  readParams(names: string[]): void;
  rebootToBootloader(): void;
  // DroneCAN through the autopilot
  canStart(bus: number): number;
  canStop(): void;
  canRefreshInfo(node: number): void;
  canFetchParams(node: number): CanParam[];
  canSetParam(node: number, name: string, value: ParamValue): GetSetResponse;
  canSave(node: number): boolean;
  canRestart(node: number): boolean;
  canUpdate(node: number, image: Uint8Array): void;
  // Missions (type: 0 mission, 1 fence, 2 rally)
  missionDownload(type: number): WireMissionItem[];
  missionUpload(items: WireMissionItem[], type: number): void;
  missionClear(type: number): void;
  // DataFlash logs on the vehicle
  logList(): LogEntry[];
  logDownload(entry: LogEntry): Uint8Array;
  logCancel(): void;
  logErase(): void;
}
export type LinkMethod = keyof LinkApi;

export type ToWorker =
  | { t: 'start' }
  /** lost: the connection dropped, as opposed to the user disconnecting. */
  | { t: 'stop'; lost?: boolean }
  | { t: 'rx'; bytes: Uint8Array }
  /** Joystick channel values. If they stop coming, the worker releases control. */
  | { t: 'joy'; us: number[] }
  | { t: 'call'; id: number; method: LinkMethod; args: unknown[] };

export type FromWorker =
  /** droppable: skip it if earlier writes are still pending. */
  | { t: 'tx'; bytes: Uint8Array; droppable?: boolean }
  /** The joystick data stopped and control was released. */
  | { t: 'joyLost' }
  | { t: 'snap'; snap: LinkSnapshot }
  | { t: 'text'; text: StatusText }
  | { t: 'params'; e: ParamEvent }
  | { t: 'cal'; s: CalState }
  /** Something to speak; `time` is when it was true. */
  | { t: 'say'; say: Say; time: number }
  | { t: 'alerts'; snap: AlertSnapshot }
  | { t: 'can'; snap: CanSnapshot }
  | { t: 'canUpdate'; p: UpdateProgress }
  | { t: 'missionProgress'; p: MissionProgress & { dir: 'up' | 'down' } }
  | { t: 'logProgress'; p: LogProgress & { id: number } }
  | { t: 'ret'; id: number; ok: true; value: unknown }
  | { t: 'ret'; id: number; ok: false; error: string };
