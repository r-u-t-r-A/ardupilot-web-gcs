/**
 * ArduPilot sensor device ids (COMPASS_DEV_ID, INS_ACC_ID, ...): bus type, bus, address and
 * device type packed in one integer. Layout and compass types from Mission Planner's
 * ExtLibs/Utilities/Device.cs (mirroring AP_HAL::Device).
 */
const BUS_TYPES = ['UNKNOWN', 'I2C', 'SPI', 'DroneCAN', 'SITL', 'MSP', 'SERIAL'];

const COMPASS_TYPES: Record<number, string> = {
  0x01: 'HMC5883_OLD', 0x02: 'LSM303D', 0x04: 'AK8963', 0x05: 'BMM150', 0x06: 'LSM9DS1', 0x07: 'HMC5883',
  0x08: 'LIS3MDL', 0x09: 'AK09916', 0x0a: 'IST8310', 0x0b: 'ICM20948', 0x0c: 'MMC3416', 0x0d: 'QMC5883L',
  0x0e: 'MAG3110', 0x0f: 'SITL', 0x10: 'IST8308', 0x11: 'RM3100', 0x12: 'RM3100_2', 0x13: 'MMC5883',
  0x14: 'AK09918', 0x15: 'AK09915', 0x16: 'QMC5883P', 0x17: 'BMM350', 0x18: 'IIS2MDC', 0x19: 'LIS2MDL', 0x1a: 'AF9838',
};

export interface DeviceId {
  busType: string;
  bus: number;
  address: number;
  devtype: number;
  /** Chip name, when the id is a compass id with a known type. */
  name?: string;
}

export function decodeDeviceId(id: number, kind: 'compass' | 'other' = 'other'): DeviceId {
  const busType = BUS_TYPES[id & 0x7] ?? `bus type ${id & 0x7}`;
  const devtype = (id >>> 16) & 0xff;
  return {
    busType,
    bus: (id >>> 3) & 0x1f,
    address: (id >>> 8) & 0xff,
    devtype,
    name: kind === 'compass' ? COMPASS_TYPES[devtype] : undefined,
  };
}

/** e.g. "IST8310 · I2C bus 0, address 0x0e". */
export function describeDeviceId(id: number, kind: 'compass' | 'other' = 'other'): string {
  if (!id) return '';
  const d = decodeDeviceId(id, kind);
  const where = d.busType === 'DroneCAN' ? `DroneCAN bus ${d.bus}, node ${d.address}` : `${d.busType} bus ${d.bus}, address 0x${d.address.toString(16).padStart(2, '0')}`;
  return `${d.name ?? `type 0x${d.devtype.toString(16)}`} · ${where}`;
}
