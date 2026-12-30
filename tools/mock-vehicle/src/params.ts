import { MAV_PARAM_TYPE } from '@gcs/mavlink';

export interface MockParam {
  name: string;
  value: number;
  type: MAV_PARAM_TYPE;
  defaultValue: number;
}

const { MAV_PARAM_TYPE_INT8: I8, MAV_PARAM_TYPE_INT16: I16, MAV_PARAM_TYPE_INT32: I32, MAV_PARAM_TYPE_REAL32: F } = MAV_PARAM_TYPE;

/**
 * A plausible ArduCopter parameter set (~1000 entries) using real parameter names, so the
 * UI shows real metadata against the mock. Values are defaults, a few changed from default.
 */
export function copterParams(plane = false): MockParam[] {
  const list: [string, number, MAV_PARAM_TYPE, number?][] = [
    ['FORMAT_VERSION', 120, I16],
    ['SYSID_THISMAV', 1, I16],
    ['SYSID_MYGCS', 255, I16],
    ['PILOT_THR_FILT', 0, F],
    ['PILOT_THR_BHV', 0, I16],
    ['PILOT_SPEED_UP', 250, I16],
    ['PILOT_SPEED_DN', 0, I16],
    ['PILOT_ACCEL_Z', 250, I16],
    ['THR_DZ', 100, I16],
    ['FS_THR_ENABLE', 1, I8],
    ['FS_THR_VALUE', 975, I16],
    ['FS_GCS_ENABLE', 0, I8],
    ['FS_EKF_ACTION', 1, I8],
    ['FS_EKF_THRESH', 0.8, F],
    ['FS_CRASH_CHECK', 1, I8],
    ['FS_OPTIONS', 16, I32],
    ['FRAME_CLASS', 1, I8, 0],
    ['FRAME_TYPE', 1, I8],
    ['FLTMODE_CH', 5, I8],
    ['FLTMODE1', 0, I8],
    ['FLTMODE2', 2, I8, 0],
    ['FLTMODE3', 5, I8, 0],
    ['FLTMODE4', 6, I8, 0],
    ['FLTMODE5', 0, I8],
    ['FLTMODE6', 9, I8, 0],
    ['DISARM_DELAY', 10, I8],
    ['ANGLE_MAX', 3000, I16],
    ['RTL_ALT', 1500, I32],
    ['RTL_SPEED', 0, I16],
    ['RTL_LOIT_TIME', 5000, I32],
    ['LAND_SPEED', 50, I16],
    ['LAND_SPEED_HIGH', 0, I16],
    ['WPNAV_SPEED', 1000, F],
    ['WPNAV_RADIUS', 200, F],
    ['WPNAV_SPEED_UP', 250, F],
    ['WPNAV_SPEED_DN', 150, F],
    ['WPNAV_ACCEL', 250, F],
    ['LOIT_SPEED', 1250, F],
    ['LOIT_ACC_MAX', 500, F],
    ['ARMING_RUDDER', 2, I8],
    ['ARMING_ACCTHRESH', 0.75, F],
    ['ARMING_OPTIONS', 0, I32],
    ['LOG_BITMASK', 180222, I32],
    ['LOG_BACKEND_TYPE', 1, I8],
    ['LOG_FILE_BUFSIZE', 200, I16],
    ['LOG_DISARMED', 0, I8],
    ['BATT_MONITOR', 4, I8, 0],
    ['BATT_CAPACITY', 5200, I32, 3300],
    ['BATT_VOLT_PIN', 14, I8],
    ['BATT_CURR_PIN', 15, I8],
    ['BATT_VOLT_MULT', 10.1, F],
    ['BATT_AMP_PERVLT', 17, F],
    ['BATT_ARM_VOLT', 0, F],
    ['BATT_LOW_VOLT', 10.5, F, 0],
    ['BATT_CRT_VOLT', 0, F],
    ['BATT_FS_LOW_ACT', 2, I8, 0],
    ['BATT_FS_CRT_ACT', 0, I8],
    ['AHRS_ORIENTATION', 0, I8],
    ['AHRS_EKF_TYPE', 3, I8],
    ['EK3_ENABLE', 1, I8],
    ['EK3_IMU_MASK', 3, I8],
    ['GPS_TYPE', 1, I8],
    ['GPS_GNSS_MODE', 0, I8],
    ['GPS_AUTO_CONFIG', 1, I8],
    ['GPS_RATE_MS', 200, I16],
    ['MOT_PWM_TYPE', 6, I8, 0],
    ['MOT_SPIN_ARM', 0.1, F],
    ['MOT_SPIN_MIN', 0.15, F],
    ['MOT_SPIN_MAX', 0.95, F],
    ['MOT_THST_EXPO', 0.65, F],
    ['MOT_THST_HOVER', 0.35, F],
    ['MOT_BAT_VOLT_MAX', 0, F],
    ['MOT_BAT_VOLT_MIN', 0, F],
    ['MOT_PWM_MIN', 1000, I16, 0],
    ['MOT_PWM_MAX', 2000, I16, 0],
    ['ATC_RAT_RLL_P', 0.135, F],
    ['ATC_RAT_RLL_I', 0.135, F],
    ['ATC_RAT_RLL_D', 0.0036, F],
    ['ATC_RAT_RLL_FLTD', 20, F],
    ['ATC_RAT_PIT_P', 0.135, F],
    ['ATC_RAT_PIT_I', 0.135, F],
    ['ATC_RAT_PIT_D', 0.0036, F],
    ['ATC_RAT_YAW_P', 0.18, F],
    ['ATC_RAT_YAW_I', 0.018, F],
    ['ATC_ANG_RLL_P', 4.5, F],
    ['ATC_ANG_PIT_P', 4.5, F],
    ['ATC_ANG_YAW_P', 4.5, F],
    ['ATC_ACCEL_R_MAX', 110000, F],
    ['ATC_ACCEL_P_MAX', 110000, F],
    ['ATC_ACCEL_Y_MAX', 27000, F],
    ['ATC_INPUT_TC', 0.15, F],
    ['INS_GYRO_FILTER', 20, I16],
    ['INS_ACCEL_FILTER', 20, I16],
    ['INS_ACCOFFS_X', 0.0123, F, 0],
    ['INS_ACCOFFS_Y', -0.081, F, 0],
    ['INS_ACCOFFS_Z', 0.204, F, 0],
    ['INS_ACCSCAL_X', 1.0012, F, 1],
    ['INS_ACCSCAL_Y', 0.9987, F, 1],
    ['INS_ACCSCAL_Z', 0.9969, F, 1],
    ['INS_HNTCH_ENABLE', 0, I8],
    ['INS_HNTCH_FREQ', 80, F],
    ['INS_HNTCH_BW', 40, F],
    ['INS_HNTCH_MODE', 1, I8],
    ['COMPASS_ENABLE', 1, I8],
    ['COMPASS_USE', 1, I8],
    ['COMPASS_AUTODEC', 1, I8],
    ['COMPASS_ORIENT', 0, I8],
    ['COMPASS_EXTERNAL', 1, I8, 0],
    ['COMPASS_OFS_X', 31.5, F, 0],
    ['COMPASS_OFS_Y', -102.25, F, 0],
    ['COMPASS_OFS_Z', 18.75, F, 0],
    ['COMPASS_DEV_ID', 97539, I32, 0],
    ['RCMAP_ROLL', 1, I8],
    ['RCMAP_PITCH', 2, I8],
    ['RCMAP_THROTTLE', 3, I8],
    ['RCMAP_YAW', 4, I8],
    ['RC_OPTIONS', 32, I32], ['RC_OVERRIDE_TIME', 3, F],
    ['RC_PROTOCOLS', 1, I32],
    ['STAT_BOOTCNT', 42, I16, 0],
    ['STAT_FLTTIME', 18234, I32, 0],
    ['STAT_RUNTIME', 99210, I32, 0],
    ['BRD_SAFETYENABLE', 1, I8],
    ['BRD_SAFETY_DEFLT', 1, I8],
    ['BRD_BOOT_DELAY', 0, I16],
    ['SCHED_LOOP_RATE', 400, I16],
    ['NTF_LED_BRIGHT', 3, I8],
    ['NTF_BUZZ_TYPES', 5, I8],
    ['FENCE_ENABLE', 0, I8],
    ['FENCE_TYPE', 7, I8],
    ['FENCE_ACTION', 1, I8],
    ['FENCE_ALT_MAX', 100, F],
    ['FENCE_RADIUS', 300, F],
    ['ESC_CALIBRATION', 0, I8],
    // Tuning (ArduCopter 4.6 names and defaults)
    ['ACRO_YAW_P', 4.5, F],
    ['ATC_THR_MIX_MAN', 0.1, F],
    ['ATC_RAT_RLL_IMAX', 0.5, F], ['ATC_RAT_RLL_FF', 0, F], ['ATC_RAT_RLL_FLTT', 20, F], ['ATC_RAT_RLL_FLTE', 0, F],
    ['ATC_RAT_PIT_IMAX', 0.5, F], ['ATC_RAT_PIT_FF', 0, F], ['ATC_RAT_PIT_FLTT', 20, F], ['ATC_RAT_PIT_FLTE', 0, F], ['ATC_RAT_PIT_FLTD', 20, F],
    ['ATC_RAT_YAW_D', 0, F], ['ATC_RAT_YAW_IMAX', 0.5, F], ['ATC_RAT_YAW_FF', 0, F], ['ATC_RAT_YAW_FLTT', 20, F], ['ATC_RAT_YAW_FLTE', 2.5, F], ['ATC_RAT_YAW_FLTD', 0, F],
    ['PSC_POSZ_P', 1, F], ['PSC_VELZ_P', 5, F], ['PSC_ACCZ_P', 0.5, F], ['PSC_ACCZ_I', 1, F], ['PSC_ACCZ_D', 0, F], ['PSC_ACCZ_IMAX', 800, F],
    ['PSC_POSXY_P', 1, F], ['PSC_VELXY_P', 2, F], ['PSC_VELXY_I', 1, F], ['PSC_VELXY_D', 0.5, F], ['PSC_VELXY_IMAX', 1000, F],
    ['INS_HNTCH_ATT', 40, F], ['INS_HNTCH_REF', 0, F], ['INS_HNTCH_OPTS', 0, I16], ['INS_HNTCH_HMNCS', 3, I8],
    ['TUNE', 0, I8], ['TUNE_MIN', 0, F], ['TUNE_MAX', 0, F],
    // Airspeed and optical flow (disabled, as on a fresh copter)
    ['ARSPD_ENABLE', 1, I8], ['ARSPD_TYPE', 0, I8], ['ARSPD_USE', 0, I8], ['ARSPD_PIN', 15, I8], ['ARSPD_BUS', 1, I8], ['ARSPD_RATIO', 1.9936, F],
    ['ARSPD_OFFSET', 0, F], ['ARSPD_AUTOCAL', 0, I8], ['ARSPD_TUBE_ORDR', 2, I8], ['ARSPD_SKIP_CAL', 0, I8], ['ARSPD_PSI_RANGE', 1, F],
    ['FLOW_TYPE', 0, I8], ['FLOW_FXSCALER', 0, I16], ['FLOW_FYSCALER', 0, I16], ['FLOW_ORIENT_YAW', 0, I16],
    ['FLOW_POS_X', 0, F], ['FLOW_POS_Y', 0, F], ['FLOW_POS_Z', 0, F], ['FLOW_ADDR', 0, I8], ['FLOW_HGT_OVR', 0, F],
    ['EK3_SRC1_POSXY', 3, I8], ['EK3_SRC1_VELXY', 3, I8], ['EK3_SRC1_POSZ', 1, I8], ['EK3_SRC1_VELZ', 3, I8],
    ['CAN_P1_DRIVER', 1, I8, 0],
    ['CAN_P2_DRIVER', 0, I8],
    ['CAN_D1_PROTOCOL', 1, I8],
    ['CAN_D1_UC_NODE', 10, I16],
    ['AHRS_TRIM_X', 0, F],
    ['AHRS_TRIM_Y', 0, F],
    ['BATT_AMP_OFFSET', 0, F],
    ['COMPASS_CAL_FIT', 16, F],
    ['COMPASS_DEV_ID2', 131874, I32, 0],
    ['COMPASS_USE2', 1, I8],
    ['COMPASS_ORIENT2', 0, I8],
    ['COMPASS_OFS2_X', -12.5, F, 0],
    ['COMPASS_OFS2_Y', 4.25, F, 0],
    ['COMPASS_OFS2_Z', 40, F, 0],
    ['COMPASS_DEV_ID3', 0, I32],
    ['COMPASS_USE3', 1, I8],
  ];
  for (let n = 1; n <= 8; n++) {
    list.push([`SERIAL${n}_PROTOCOL`, n <= 2 ? 2 : n === 3 ? 5 : -1, I8], [`SERIAL${n}_BAUD`, n <= 2 ? 57 : 115, I32], [`SERIAL${n}_OPTIONS`, 0, I16]);
  }
  list.push(['SERIAL0_PROTOCOL', 2, I8], ['SERIAL0_BAUD', 115, I32]);
  for (let n = 1; n <= 16; n++) {
    const fn = n <= 4 ? 32 + n : 0;
    list.push(
      [`SERVO${n}_FUNCTION`, fn, I16], [`SERVO${n}_MIN`, 1100, I16], [`SERVO${n}_MAX`, 1900, I16],
      [`SERVO${n}_TRIM`, 1500, I16], [`SERVO${n}_REVERSED`, 0, I8],
    );
    list.push(
      [`RC${n}_MIN`, n <= 4 ? 982 : 1100, I16, 1100], [`RC${n}_MAX`, n <= 4 ? 2006 : 1900, I16, 1900],
      [`RC${n}_TRIM`, n === 3 ? 982 : 1500, I16, 1500], [`RC${n}_REVERSED`, 0, I8], [`RC${n}_DZ`, n <= 4 ? 20 : 0, I16, 0],
      [`RC${n}_OPTION`, n === 7 ? 41 : 0, I16, 0],
    );
  }
  for (let n = 0; n <= 6; n++) {
    for (const s of ['RAW_SENS', 'EXT_STAT', 'RC_CHAN', 'POSITION', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'PARAMS', 'ADSB']) {
      list.push([`SR${n}_${s}`, n === 0 ? 2 : 4, I16]);
    }
  }
  if (plane) {
    // Only what the plane features use; SIM_ENGINE_MUL is ArduPilot SITL's own "engine failure" parameter
    const over = new Map([['ARSPD_TYPE', 1], ['ARSPD_USE', 1]]);
    for (const e of list) if (over.has(e[0])) e[1] = over.get(e[0])!;
    list.push(['THR_MAX', 100, I8], ['THR_MIN', 0, I8], ['TRIM_THROTTLE', 50, I8], ['AIRSPEED_CRUISE', 18, F], ['AIRSPEED_MIN', 11, F], ['THR_FAILSAFE', 1, I8], ['SIM_ENGINE_MUL', 1, F],
      // Test controls, not ArduPilot's: the airspeed, and 1 = stop sending anything
      ['MOCK_AIRSPEED', 18, F], ['MOCK_SILENT', 0, I8]);
  }
  // Remaining bulk: per-instance sensor/driver params, to get a realistic count (~1000).
  for (let n = 1; n <= 3; n++) {
    for (const s of ['TYPE', 'PIN', 'SCALING', 'OFFSET', 'FUNCTION', 'MIN_CM', 'MAX_CM', 'STOP_PIN', 'RMETRIC',
      'PWRRNG', 'GNDCLEAR', 'ADDR', 'POS_X', 'POS_Y', 'POS_Z', 'ORIENT', 'WSP_MAVG', 'WSP_MEDF', 'WSP_FRQ', 'WSP_AVG',
      'WSP_THR', 'WSP_BAUD', 'RECV_ID']) {
      // ArduPilot defaults: pointing down (ORIENT 25), 20-700 cm
      const def = s === 'ORIENT' ? 25 : s === 'MIN_CM' ? 20 : s === 'MAX_CM' ? 700 : s === 'SCALING' ? 3 : s === 'GNDCLEAR' ? 10 : 0;
      list.push([`RNGFND${n}_${s}`, def, s.startsWith('POS') || s === 'SCALING' || s === 'OFFSET' ? F : I16]);
    }
  }
  // Padding to a realistic count; deliberately fake names (no metadata exists for these).
  for (let n = 0; list.length < 1000; n++) list.push([`MOCK_PAD${n}`, 0, I32]);

  const seen = new Set<string>();
  return list
    .filter(([name]) => !seen.has(name) && seen.add(name))
    .map(([name, value, type, def]) => ({ name, value, type, defaultValue: def ?? value }));
}
