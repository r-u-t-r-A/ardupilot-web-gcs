import { MAV_SYS_STATUS_SENSOR } from '@gcs/mavlink';
import type { Firmware } from './modes.ts';

/** Plain, structured-clone-friendly snapshot of one vehicle (posted from the worker to the UI). */
export interface VehicleState {
  sysid: number;
  compid: number;
  mavType: number;
  autopilot: number;
  firmware: Firmware;
  armed: boolean;
  customMode: number;
  modeName: string;
  systemStatus: number;
  version?: FirmwareVersion;
  /** Board/build name from the boot banner (e.g. "Here4FC"); exact even when board ids are shared. */
  boardName?: string;
  attitude: { roll: number; pitch: number; yaw: number }; // degrees
  position: { lat: number; lon: number; altMsl: number; altRel: number; heading: number };
  gps: { fixType: number; satellites: number; hdop: number };
  hud: { airspeed: number; groundspeed: number; climb: number; throttle: number };
  battery: { voltage: number; current: number; remaining: number };
  sensors: { present: number; enabled: number; health: number };
  /** From SYS_STATUS: the autopilot's own pre-arm check result (undefined until reported). */
  prearmOk?: boolean;
  /** RC input PWM (µs), up to 18 channels; 0 = not present. rssi 0-254, 255 = unknown. */
  rc: { channels: number[]; rssi: number; count: number };
  /** Servo/ESC output PWM (µs), outputs 1-16. */
  servo: number[];
  home?: { lat: number; lon: number; alt: number };
  /** EKF_STATUS_REPORT: flags plus normalized variances (ArduPilot: >0.5 warning, >0.8 bad). */
  ekf?: { flags: number; velocity: number; posHoriz: number; posVert: number; compass: number; terrain: number };
  /** VIBRATION: m/s/s per axis, accelerometer clipping counts. */
  vibe?: { x: number; y: number; z: number; clip: [number, number, number] };
  /** DISTANCE_SENSOR by sensor id: rangefinder readings in metres. */
  rangefinders: Rangefinder[];
  /** SCALED_PRESSURE: differential pressure (airspeed sensor) in Pa and its temperature in °C. */
  pressure?: { diffPa: number; tempC: number };
  /** OPTICAL_FLOW */
  flow?: { quality: number; rateX: number; rateY: number; compX: number; compY: number; groundDistance: number };
}

export interface Rangefinder {
  id: number;
  distance: number;
  min: number;
  max: number;
  /** MAV_SENSOR_ORIENTATION (25 = pitch 270, i.e. downward) */
  orientation: number;
  /** 0 unknown, 1 worst ... 100 best; 255? some drivers send -1 for invalid */
  quality: number;
  updated: number;
}

export interface FirmwareVersion {
  major: number;
  minor: number;
  patch: number;
  type: 'dev' | 'alpha' | 'beta' | 'rc' | 'official';
  gitHash: string;
  boardVersion: number;
  /** Bootloader board id (upper 16 bits of board_version), e.g. 1043 = Here4FC. */
  boardId: number;
  vendorId: number;
  productId: number;
  capabilities: bigint;
}

export type LinkStatus = 'waiting' | 'connected' | 'lost';

export interface LinkSnapshot {
  status: LinkStatus;
  /** Valid MAVLink messages received in the last second. */
  messagesPerSecond: number;
  crcErrors: number;
  /** Time to the vehicle and back, ms; undefined until it has answered once. */
  delayMs?: number;
  vehicle: VehicleState | null;
}

export interface StatusText {
  time: number;
  severity: number;
  text: string;
}

/**
 * False when no battery monitor is configured (ArduPilot BATT_MONITOR = 0): voltage then reads 0.
 * ArduPilot still marks the battery sensor *present* in that case, but not *enabled*.
 */
export const hasBatteryMonitor = (v: VehicleState) =>
  (v.sensors.present & v.sensors.enabled & MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_SENSOR_BATTERY) !== 0;

/**
 * ArduPilot's banner line naming the board and its serial number, e.g.
 * "Here4FC 00330039 31335108 34343730" (the line Mission Planner keeps as SerialString).
 */
export function boardNameFromBanner(text: string): string | undefined {
  return text.match(/^(\S+) [0-9A-F]{8} [0-9A-F]{8} [0-9A-F]{8}$/)?.[1];
}

export function newVehicle(sysid: number, compid: number): VehicleState {
  return {
    sysid, compid, mavType: 0, autopilot: 0, firmware: 'unknown', armed: false,
    customMode: 0, modeName: '', systemStatus: 0,
    attitude: { roll: 0, pitch: 0, yaw: 0 },
    position: { lat: 0, lon: 0, altMsl: 0, altRel: 0, heading: 0 },
    gps: { fixType: 0, satellites: 0, hdop: 0 },
    hud: { airspeed: 0, groundspeed: 0, climb: 0, throttle: 0 },
    battery: { voltage: 0, current: 0, remaining: -1 },
    sensors: { present: 0, enabled: 0, health: 0 },
    rc: { channels: [], rssi: 255, count: 0 },
    servo: [],
    rangefinders: [],
  };
}

const VERSION_TYPES: Record<number, FirmwareVersion['type']> = { 0: 'dev', 64: 'alpha', 128: 'beta', 192: 'rc', 255: 'official' };

export function decodeVersion(v: {
  flight_sw_version: number; flight_custom_version: Uint8Array; board_version: number;
  vendor_id: number; product_id: number; capabilities: bigint;
}): FirmwareVersion {
  const sw = v.flight_sw_version;
  const hashBytes = Array.from(v.flight_custom_version).filter((b) => b !== 0);
  return {
    major: (sw >>> 24) & 0xff,
    minor: (sw >>> 16) & 0xff,
    patch: (sw >>> 8) & 0xff,
    type: VERSION_TYPES[sw & 0xff] ?? 'dev',
    gitHash: String.fromCharCode(...hashBytes),
    boardVersion: v.board_version,
    boardId: v.board_version >>> 16,
    vendorId: v.vendor_id,
    productId: v.product_id,
    capabilities: v.capabilities,
  };
}
