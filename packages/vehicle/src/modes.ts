import { COPTER_MODE, MAV_TYPE, PLANE_MODE, ROVER_MODE, SUB_MODE, TRACKER_MODE } from '@gcs/mavlink';

export type Firmware = 'copter' | 'plane' | 'rover' | 'sub' | 'tracker' | 'unknown';

export function firmwareForType(type: number): Firmware {
  switch (type) {
    case MAV_TYPE.MAV_TYPE_FIXED_WING:
    case MAV_TYPE.MAV_TYPE_VTOL_TAILSITTER_DUOROTOR:
    case MAV_TYPE.MAV_TYPE_VTOL_TAILSITTER_QUADROTOR:
    case MAV_TYPE.MAV_TYPE_VTOL_TILTROTOR:
    case MAV_TYPE.MAV_TYPE_VTOL_FIXEDROTOR:
    case MAV_TYPE.MAV_TYPE_VTOL_TAILSITTER:
    case MAV_TYPE.MAV_TYPE_VTOL_TILTWING:
    case MAV_TYPE.MAV_TYPE_VTOL_RESERVED5:
      return 'plane';
    case MAV_TYPE.MAV_TYPE_GROUND_ROVER:
    case MAV_TYPE.MAV_TYPE_SURFACE_BOAT:
      return 'rover';
    case MAV_TYPE.MAV_TYPE_SUBMARINE:
      return 'sub';
    case MAV_TYPE.MAV_TYPE_ANTENNA_TRACKER:
      return 'tracker';
    case MAV_TYPE.MAV_TYPE_QUADROTOR:
    case MAV_TYPE.MAV_TYPE_COAXIAL:
    case MAV_TYPE.MAV_TYPE_HELICOPTER:
    case MAV_TYPE.MAV_TYPE_HEXAROTOR:
    case MAV_TYPE.MAV_TYPE_OCTOROTOR:
    case MAV_TYPE.MAV_TYPE_TRICOPTER:
    case MAV_TYPE.MAV_TYPE_DODECAROTOR:
    case MAV_TYPE.MAV_TYPE_DECAROTOR:
      return 'copter';
    default:
      return 'unknown';
  }
}

const MODE_ENUMS: Record<Firmware, [Record<number, string>, string] | undefined> = {
  copter: [COPTER_MODE as unknown as Record<number, string>, 'COPTER_MODE_'],
  plane: [PLANE_MODE as unknown as Record<number, string>, 'PLANE_MODE_'],
  rover: [ROVER_MODE as unknown as Record<number, string>, 'ROVER_MODE_'],
  sub: [SUB_MODE as unknown as Record<number, string>, 'SUB_MODE_'],
  tracker: [TRACKER_MODE as unknown as Record<number, string>, 'TRACKER_MODE_'],
  unknown: undefined,
};

/** ArduPilot custom_mode -> display name, taken from the dialect's *_MODE enums. */
export function modeName(fw: Firmware, customMode: number): string {
  const e = MODE_ENUMS[fw];
  const name = e?.[0][customMode];
  return typeof name === 'string' ? name.slice(e![1].length) : `Mode(${customMode})`;
}

/** All selectable modes for a firmware, as [customMode, name] pairs. */
export function modeList(fw: Firmware): [number, string][] {
  const e = MODE_ENUMS[fw];
  if (!e) return [];
  return Object.entries(e[0])
    .filter(([k]) => /^\d+$/.test(k))
    .map(([k, v]) => [Number(k), v.slice(e[1].length)]);
}
