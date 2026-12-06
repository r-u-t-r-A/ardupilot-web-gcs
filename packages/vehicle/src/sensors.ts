import { MAV_SYS_STATUS_SENSOR as S } from '@gcs/mavlink';

/**
 * SYS_STATUS sensor bits -> stable keys (the UI translates them). Listed explicitly:
 * the enum's names don't share one prefix (MAV_SYS_STATUS_SENSOR_GPS vs MAV_SYS_STATUS_AHRS),
 * so deriving labels from them is error-prone.
 */
export const SENSOR_KEYS: Record<number, string> = {
  [S.MAV_SYS_STATUS_SENSOR_3D_GYRO]: 'gyro',
  [S.MAV_SYS_STATUS_SENSOR_3D_ACCEL]: 'accel',
  [S.MAV_SYS_STATUS_SENSOR_3D_MAG]: 'compass',
  [S.MAV_SYS_STATUS_SENSOR_ABSOLUTE_PRESSURE]: 'baro',
  [S.MAV_SYS_STATUS_SENSOR_DIFFERENTIAL_PRESSURE]: 'airspeed',
  [S.MAV_SYS_STATUS_SENSOR_GPS]: 'gps',
  [S.MAV_SYS_STATUS_SENSOR_OPTICAL_FLOW]: 'opticalFlow',
  [S.MAV_SYS_STATUS_SENSOR_VISION_POSITION]: 'vision',
  [S.MAV_SYS_STATUS_SENSOR_LASER_POSITION]: 'rangefinder',
  [S.MAV_SYS_STATUS_SENSOR_EXTERNAL_GROUND_TRUTH]: 'groundTruth',
  [S.MAV_SYS_STATUS_SENSOR_ANGULAR_RATE_CONTROL]: 'rateControl',
  [S.MAV_SYS_STATUS_SENSOR_ATTITUDE_STABILIZATION]: 'attitudeControl',
  [S.MAV_SYS_STATUS_SENSOR_YAW_POSITION]: 'yawControl',
  [S.MAV_SYS_STATUS_SENSOR_Z_ALTITUDE_CONTROL]: 'altitudeControl',
  [S.MAV_SYS_STATUS_SENSOR_XY_POSITION_CONTROL]: 'positionControl',
  [S.MAV_SYS_STATUS_SENSOR_MOTOR_OUTPUTS]: 'motorOutputs',
  [S.MAV_SYS_STATUS_SENSOR_RC_RECEIVER]: 'rc',
  [S.MAV_SYS_STATUS_SENSOR_3D_GYRO2]: 'gyro2',
  [S.MAV_SYS_STATUS_SENSOR_3D_ACCEL2]: 'accel2',
  [S.MAV_SYS_STATUS_SENSOR_3D_MAG2]: 'compass2',
  [S.MAV_SYS_STATUS_GEOFENCE]: 'geofence',
  [S.MAV_SYS_STATUS_AHRS]: 'ahrs',
  [S.MAV_SYS_STATUS_TERRAIN]: 'terrain',
  [S.MAV_SYS_STATUS_REVERSE_MOTOR]: 'reverseMotor',
  [S.MAV_SYS_STATUS_LOGGING]: 'logging',
  [S.MAV_SYS_STATUS_SENSOR_BATTERY]: 'battery',
  [S.MAV_SYS_STATUS_SENSOR_PROXIMITY]: 'proximity',
  [S.MAV_SYS_STATUS_SENSOR_SATCOM]: 'satcom',
  [S.MAV_SYS_STATUS_PREARM_CHECK]: 'prearm',
  [S.MAV_SYS_STATUS_OBSTACLE_AVOIDANCE]: 'obstacleAvoidance',
  [S.MAV_SYS_STATUS_SENSOR_PROPULSION]: 'propulsion',
};

/** Bit 31 says "extended sensor flags are in use"; it is not a sensor. */
const NOT_A_SENSOR = S.MAV_SYS_STATUS_EXTENSION_USED;

/** Keys of sensors that are present and enabled but report unhealthy. */
export function unhealthySensors(s: { present: number; enabled: number; health: number }): string[] {
  const bad = (s.present & s.enabled & ~s.health) >>> 0;
  const out: string[] = [];
  for (let bit = 0; bit < 32; bit++) {
    const mask = 2 ** bit;
    if (mask === NOT_A_SENSOR || !(bad & mask)) continue;
    out.push(SENSOR_KEYS[mask] ?? `bit${bit}`);
  }
  return out;
}
