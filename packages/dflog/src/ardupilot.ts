/** ArduPilot log event ids (AP_Logger LogEvent) and error subsystems (LogErrorSubsystem), the common ones. */
export const LOG_EVENTS: Record<number, string> = {
  10: 'Armed', 11: 'Disarmed', 15: 'Auto armed', 17: 'Land complete (maybe)', 18: 'Land complete', 19: 'Lost GPS',
  21: 'Flip start', 22: 'Flip end', 25: 'Set home', 28: 'Not landed', 30: 'Autotune initialised', 31: 'Autotune off',
  32: 'Autotune restart', 33: 'Autotune success', 34: 'Autotune failed', 35: 'Autotune reached limit', 36: 'Autotune pilot testing',
  37: 'Autotune saved gains', 38: 'Save trim', 41: 'Fence enabled', 42: 'Fence disabled', 46: 'Gripper grab', 47: 'Gripper release',
  50: 'Parachute enabled', 51: 'Parachute released', 52: 'Landing gear deployed', 53: 'Landing gear retracted',
  54: 'Motors emergency stopped', 55: 'Motors emergency stop cleared', 56: 'Motor interlock disabled', 57: 'Motor interlock enabled',
  60: 'EKF altitude reset', 61: 'Land cancelled by pilot', 62: 'EKF yaw reset', 67: 'GPS primary changed',
};

export const ERROR_SUBSYSTEMS: Record<number, string> = {
  1: 'Main', 2: 'Radio', 3: 'Compass', 4: 'Optical flow', 5: 'Radio failsafe', 6: 'Battery failsafe', 7: 'GPS failsafe',
  8: 'GCS failsafe', 9: 'Fence failsafe', 10: 'Flight mode', 11: 'GPS', 12: 'Crash check', 13: 'Flip', 14: 'Autotune',
  15: 'Parachute', 16: 'EKF check', 17: 'EKF failsafe', 18: 'Barometer', 19: 'CPU', 20: 'ADS-B failsafe', 21: 'Terrain',
  22: 'Navigation', 23: 'Terrain failsafe', 24: 'EKF primary', 25: 'Thrust loss', 26: 'Sensor failsafe', 27: 'Leak failsafe',
  28: 'Pilot input', 29: 'Vibration failsafe', 30: 'Internal error', 31: 'Dead reckoning failsafe',
};

export const eventName = (id: number): string => LOG_EVENTS[id] ?? `Event ${id}`;
/** ECode 0 usually means the error cleared. */
export const errorText = (subsys: number, code: number): string => `${ERROR_SUBSYSTEMS[subsys] ?? `Subsystem ${subsys}`}: ${code === 0 ? 'cleared' : `error ${code}`}`;
