import { MAV_CMD } from '@gcs/mavlink';
import table from './mavcmd.json';

/**
 * Mission command parameter labels per vehicle, from Mission Planner's mavcmd.xml
 * (regenerate with scripts/mavcmd.ts). Index 0-3: param1-4, 4-6: x/y/z.
 */
type Vehicle = 'copter' | 'plane' | 'rover';
const TABLE = table as Record<Vehicle, Record<string, string[]>>;

export function vehicleTable(firmware: string): Vehicle {
  return firmware === 'plane' ? 'plane' : firmware === 'rover' ? 'rover' : 'copter';
}

export function commandLabels(firmware: string, command: number): string[] | undefined {
  return TABLE[vehicleTable(firmware)][command];
}

/** Commands Mission Planner offers for this vehicle, as [id, name] (name without MAV_CMD_[NAV_]). */
export function commandList(firmware: string): [number, string][] {
  return Object.keys(TABLE[vehicleTable(firmware)])
    .map(Number)
    .map((id) => [id, commandName(id)] as [number, string]);
}

export function commandName(id: number): string {
  const n = (MAV_CMD as unknown as Record<number, string>)[id];
  return n ? n.replace(/^MAV_CMD_(NAV_)?/, '') : `CMD ${id}`;
}

/** Whether the item has a position on the map: its X/Y are latitude/longitude. */
export function hasLocation(firmware: string, command: number): boolean {
  const l = commandLabels(firmware, command);
  if (l) return /^lat/i.test(l[4]);
  // Not in the table: the NAV commands that take a position
  return [MAV_CMD.MAV_CMD_NAV_WAYPOINT, MAV_CMD.MAV_CMD_NAV_SPLINE_WAYPOINT, MAV_CMD.MAV_CMD_NAV_LOITER_UNLIM, MAV_CMD.MAV_CMD_NAV_LOITER_TURNS,
    MAV_CMD.MAV_CMD_NAV_LOITER_TIME, MAV_CMD.MAV_CMD_NAV_LAND, MAV_CMD.MAV_CMD_DO_SET_ROI].includes(command);
}
