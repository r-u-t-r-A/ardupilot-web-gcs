import { i18n } from './index.ts';

/**
 * Errors come from packages without translations, and from the worker as plain text. These are the
 * ones seen while operating a vehicle; anything else is shown as it is, in English.
 */
const KNOWN: [RegExp, string][] = [
  [/^No COMMAND_ACK for (?<command>.+)$/, 'noAck'],
  [/^(?<command>.+) was cancelled or replaced by a newer command$/, 'cancelled'],
  [/^No GPS position$/, 'noGps'],
  [/^No vehicle$/, 'noVehicle'],
  [/^Not connected$/, 'notConnected'],
  [/^This vehicle has no (?<mode>.+) mode$/, 'noMode'],
  [/^Invalid value: (?<value>.*)$/, 'invalidValue'],
  [/^Joystick control ended$/, 'joystickEnded'],
  [/^Could not connect to (?<url>.+)$/, 'connect'],
  [/^WebSocket closed \((?<code>\d+)\)$/, 'closed'],
  [/^Serial port closed$/, 'serialClosed'],
  [/^No parameters received from the autopilot$/, 'noParams'],
  [/^Only received (?<n>\d+) of (?<total>\d+) parameters$/, 'someParams'],
];

export function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [re, key] of KNOWN) {
    const m = re.exec(msg);
    if (m) return i18n.global.t(`error.${key}`, { ...m.groups });
  }
  return msg;
}
