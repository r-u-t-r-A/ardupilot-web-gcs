import { MAV_FRAME } from '@gcs/mavlink';

/** A mission item as the GCS edits it (positions in degrees; converted to *1e7 ints on the wire). */
export interface MissionItem {
  command: number;
  frame: number;
  /** Item 0 of a downloaded mission is home on ArduPilot. */
  current?: number;
  autocontinue: number;
  param1: number;
  param2: number;
  param3: number;
  param4: number;
  /** Latitude (deg) */
  x: number;
  /** Longitude (deg) */
  y: number;
  /** Altitude (m) in `frame` */
  z: number;
}

export enum MissionType { MISSION = 0, FENCE = 1, RALLY = 2 }

/** Altitude frames offered in the editor. MISSION_ITEM_INT's *_INT frames map onto these. */
export const ALT_FRAMES = [
  { frame: MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT, key: 'relative' },
  { frame: MAV_FRAME.MAV_FRAME_GLOBAL, key: 'absolute' },
  { frame: MAV_FRAME.MAV_FRAME_GLOBAL_TERRAIN_ALT, key: 'terrain' },
] as const;

/** GLOBAL_INT -> GLOBAL etc.: ArduPilot reports either; the editor uses one set. */
export function normalizeFrame(frame: number): number {
  switch (frame) {
    case MAV_FRAME.MAV_FRAME_GLOBAL_INT: return MAV_FRAME.MAV_FRAME_GLOBAL;
    case MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT: return MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT;
    case MAV_FRAME.MAV_FRAME_GLOBAL_TERRAIN_ALT_INT: return MAV_FRAME.MAV_FRAME_GLOBAL_TERRAIN_ALT;
    default: return frame;
  }
}

export function newItem(command: number, lat = 0, lon = 0, alt = 0, frame: number = MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT): MissionItem {
  return { command, frame, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, x: lat, y: lon, z: alt };
}
