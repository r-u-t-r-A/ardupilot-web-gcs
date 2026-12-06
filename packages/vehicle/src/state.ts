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
  attitude: { roll: number; pitch: number; yaw: number }; // degrees
  position: { lat: number; lon: number; altMsl: number; altRel: number; heading: number };
  gps: { fixType: number; satellites: number; hdop: number };
  hud: { airspeed: number; groundspeed: number; climb: number; throttle: number };
  battery: { voltage: number; current: number; remaining: number };
  sensors: { present: number; enabled: number; health: number };
}

export interface FirmwareVersion {
  major: number;
  minor: number;
  patch: number;
  type: 'dev' | 'alpha' | 'beta' | 'rc' | 'official';
  gitHash: string;
  boardVersion: number;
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
  vehicle: VehicleState | null;
}

export interface StatusText {
  time: number;
  severity: number;
  text: string;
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
    vendorId: v.vendor_id,
    productId: v.product_id,
    capabilities: v.capabilities,
  };
}
