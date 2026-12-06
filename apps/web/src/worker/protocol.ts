import type { LinkSnapshot, Param, ParamEvent, StatusText } from '@gcs/vehicle';

/** Calls the UI can make into the link worker. */
export interface LinkApi {
  arm(arm: boolean, force?: boolean): number;
  setMode(customMode: number): number;
  command(command: number, params: number[]): number;
  refreshParams(): void;
  /** Resolves with the value the autopilot confirmed; rejects if it was not stored. */
  setParam(name: string, value: number): Param;
  reboot(): number;
  runPrearmChecks(): number;
}
export type LinkMethod = keyof LinkApi;

export type ToWorker =
  | { t: 'start' }
  | { t: 'stop' }
  | { t: 'rx'; bytes: Uint8Array }
  | { t: 'call'; id: number; method: LinkMethod; args: unknown[] };

export type FromWorker =
  | { t: 'tx'; bytes: Uint8Array }
  | { t: 'snap'; snap: LinkSnapshot }
  | { t: 'text'; text: StatusText }
  | { t: 'params'; e: ParamEvent }
  | { t: 'ret'; id: number; ok: true; value: unknown }
  | { t: 'ret'; id: number; ok: false; error: string };
