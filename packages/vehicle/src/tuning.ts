/**
 * Initial tuning parameters from prop size and battery, exactly as Mission Planner's
 * "Initial Parameters" calculator (GCSViews/ConfigurationView/ConfigInitialParams.cs), which
 * implements ArduPilot's tuning guide:
 * https://ardupilot.org/copter/docs/tuning-process-instructions.html
 */

export type BatteryType = 'LiPo' | 'LiPoHV' | 'LiIon';

/** Cell voltages Mission Planner fills in for each battery type: [max, min]. */
export const BATTERY_CELL_VOLTS: Record<BatteryType, [number, number]> = {
  LiPo: [4.2, 3.3],
  LiPoHV: [4.35, 3.3],
  LiIon: [4.1, 2.8],
};

export interface InitialParamsInput {
  /** Propeller diameter in inches. */
  propInches: number;
  cells: number;
  cellMaxVolts: number;
  cellMinVolts: number;
  /** T-Motor "Alpha"/"Flame" style ESCs: MOT_THST_EXPO 0.2 and PWM range 1100-1940. */
  tmotor?: boolean;
  /** Also add suggested battery failsafes and a fence (4.x multicopters only). */
  suggested?: boolean;
}

/** .NET Math.Round: midpoints round to even ("banker's rounding"). */
export function roundHalfEven(value: number, digits = 0): number {
  const m = 10 ** digits;
  const x = value * m;
  const r = Math.round(x);
  const isHalf = Math.abs(x % 1) === 0.5;
  return (isHalf ? (r % 2 === 0 ? r : r - 1) : r) / m;
}

/** Mission Planner's RoundTo: negative precision rounds to tens/hundreds, half up. */
export function roundTo(value: number, precision: number): number {
  if (precision >= 0) return roundHalfEven(value, precision);
  const p = 10 ** -precision;
  const v = value + (5 * p) / 10;
  return roundHalfEven(v - (v % p), 0);
}

export interface CalculatedParams {
  acro_yaw_p: number;
  atc_accel_p_max: number;
  atc_accel_r_max: number;
  atc_accel_y_max: number;
  ins_gyro_filter: number;
  atc_rat_pit_fltd: number;
  atc_rat_pit_flte: number;
  atc_rat_pit_fltt: number;
  atc_rat_rll_fltd: number;
  atc_rat_rll_flte: number;
  atc_rat_rll_fltt: number;
  atc_rat_yaw_fltd: number;
  atc_rat_yaw_flte: number;
  atc_rat_yaw_fltt: number;
  atc_thr_mix_man: number;
  ins_accel_filter: number;
  mot_thst_expo: number;
  mot_thst_hover: number;
  batt_arm_volt: number;
  batt_crt_volt: number;
  batt_low_volt: number;
  mot_bat_volt_max: number;
  mot_bat_volt_min: number;
}

/** ConfigInitialParams.calc_values(), formula for formula. */
export function calcValues(i: InitialParamsInput): CalculatedParams {
  const prop = i.propInches;
  const atc_accel_y_max = Math.max(8000, roundTo(-900 * prop + 36000, -2));
  const atc_accel_p_max = Math.max(10000, roundTo(-2.613267 * prop ** 3 + 343.39216 * prop ** 2 - 15083.7121 * prop + 235771, -2));
  const ins_gyro_filter = Math.max(20, roundHalfEven(289.22 * prop ** -0.838, 0));
  const half = Math.max(10, ins_gyro_filter / 2);
  return {
    acro_yaw_p: (0.5 * atc_accel_y_max) / 4500,
    atc_accel_p_max,
    atc_accel_r_max: atc_accel_p_max,
    atc_accel_y_max,
    ins_gyro_filter,
    atc_rat_pit_fltd: half,
    atc_rat_pit_flte: 0,
    atc_rat_pit_fltt: half,
    atc_rat_rll_fltd: half,
    atc_rat_rll_flte: 0,
    atc_rat_rll_fltt: half,
    atc_rat_yaw_fltd: 0,
    atc_rat_yaw_flte: 2,
    atc_rat_yaw_fltt: half,
    atc_thr_mix_man: 0.1,
    ins_accel_filter: 10,
    mot_thst_expo: i.tmotor ? 0.2 : Math.min(roundHalfEven(0.15686 * Math.log(prop) + 0.23693, 2), 0.8),
    mot_thst_hover: 0.2,
    batt_arm_volt: (i.cells - 1) * 0.1 + (i.cellMinVolts + 0.3) * i.cells,
    batt_crt_volt: (i.cellMinVolts + 0.2) * i.cells,
    batt_low_volt: (i.cellMinVolts + 0.3) * i.cells,
    mot_bat_volt_max: i.cellMaxVolts * i.cells,
    mot_bat_volt_min: i.cellMinVolts * i.cells,
  };
}

export interface InitialParamsContext {
  /** Does the vehicle have this parameter? */
  has(name: string): boolean;
  /** QuadPlane: Q_A_ / Q_M_ instead of ATC_ / MOT_. */
  quadplane?: boolean;
}

/**
 * The parameters to change, named as ConfigInitialParams.btn_docalc_Click names them for the
 * connected vehicle (4.x vs 3.x filter names, ACCEL vs ACC with /100, QuadPlane prefixes).
 */
export function initialParams(input: InitialParamsInput, ctx: InitialParamsContext): Map<string, number> {
  if (!(input.propInches > 0)) throw new RangeError('Prop size must be larger than zero.');
  if (!(input.cells >= 1)) throw new RangeError('Battery cell count must be at least 1.');
  const v = calcValues(input);
  const atc = ctx.quadplane ? 'Q_A' : 'ATC';
  const mot = ctx.quadplane ? 'Q_M' : 'MOT';
  const out = new Map<string, number>();
  out.set('ACRO_YAW_P', v.acro_yaw_p);
  if (ctx.has(`${atc}_ACCEL_P_MAX`)) {
    out.set(`${atc}_ACCEL_P_MAX`, v.atc_accel_p_max);
    out.set(`${atc}_ACCEL_R_MAX`, v.atc_accel_r_max);
    out.set(`${atc}_ACCEL_Y_MAX`, v.atc_accel_y_max);
  } else {
    out.set(`${atc}_ACC_P_MAX`, v.atc_accel_p_max / 100);
    out.set(`${atc}_ACC_R_MAX`, v.atc_accel_r_max / 100);
    out.set(`${atc}_ACC_Y_MAX`, v.atc_accel_y_max / 100);
  }
  // Mission Planner checks the firmware major version; the parameter names say the same thing.
  if (ctx.has(`${atc}_RAT_PIT_FLTD`) || !ctx.has(`${atc}_RAT_PIT_FILT`)) {
    out.set(`${atc}_RAT_PIT_FLTD`, v.atc_rat_pit_fltd);
    out.set(`${atc}_RAT_PIT_FLTE`, v.atc_rat_pit_flte);
    out.set(`${atc}_RAT_PIT_FLTT`, v.atc_rat_pit_fltt);
    out.set(`${atc}_RAT_RLL_FLTD`, v.atc_rat_rll_fltd);
    out.set(`${atc}_RAT_RLL_FLTE`, v.atc_rat_rll_flte);
    out.set(`${atc}_RAT_RLL_FLTT`, v.atc_rat_rll_fltt);
    out.set(`${atc}_RAT_YAW_FLTD`, v.atc_rat_yaw_fltd);
    out.set(`${atc}_RAT_YAW_FLTE`, v.atc_rat_yaw_flte);
    out.set(`${atc}_RAT_YAW_FLTT`, v.atc_rat_yaw_fltt);
  } else {
    out.set(`${atc}_RAT_PIT_FILT`, v.atc_rat_pit_fltd);
    out.set(`${atc}_RAT_RLL_FILT`, v.atc_rat_rll_fltd);
    out.set(`${atc}_RAT_YAW_FILT`, v.atc_rat_yaw_flte);
  }
  out.set(`${atc}_THR_MIX_MAN`, v.atc_thr_mix_man);
  out.set('INS_ACCEL_FILTER', v.ins_accel_filter);
  out.set('INS_GYRO_FILTER', v.ins_gyro_filter);
  out.set(`${mot}_THST_EXPO`, v.mot_thst_expo);
  out.set(`${mot}_THST_HOVER`, v.mot_thst_hover);
  out.set('BATT_ARM_VOLT', v.batt_arm_volt);
  out.set('BATT_CRT_VOLT', v.batt_crt_volt);
  out.set('BATT_LOW_VOLT', v.batt_low_volt);
  out.set(`${mot}_BAT_VOLT_MAX`, v.mot_bat_volt_max);
  out.set(`${mot}_BAT_VOLT_MIN`, v.mot_bat_volt_min);
  if (input.tmotor) {
    out.set(`${mot}_PWM_MIN`, 1100);
    out.set(`${mot}_PWM_MAX`, 1940);
  }
  if (input.suggested && !ctx.quadplane && ctx.has(`${atc}_RAT_PIT_FLTD`)) {
    out.set('BATT_FS_CRT_ACT', 1);
    out.set('BATT_FS_LOW_ACT', 2);
    out.set('FENCE_ACTION', 3);
    out.set('FENCE_ALT_MAX', 120);
    out.set('FENCE_ENABLE', 1);
    out.set('FENCE_RADIUS', 150);
    out.set('FENCE_TYPE', 7);
  }
  return out;
}

/** What Mission Planner tells you to do after the first test flight. */
export function afterFirstFlight(ctx: InitialParamsContext): string[] {
  const atc = ctx.quadplane ? 'Q_A' : 'ATC';
  const mot = ctx.quadplane ? 'Q_M' : 'MOT';
  const psc = ctx.quadplane ? 'Q_P' : 'PSC';
  // ArduPilot 4.7 renamed the vertical acceleration gains and made them 10x smaller.
  const hover = ctx.has(`${psc}_D_ACC_P`)
    ? [`${psc}_D_ACC_P = 0.1 × ${mot}_THST_HOVER`, `${psc}_D_ACC_I = 0.2 × ${mot}_THST_HOVER`]
    : [`${psc}_ACCZ_P = ${mot}_THST_HOVER`, `${psc}_ACCZ_I = 2 × ${mot}_THST_HOVER`];
  return [`${atc}_THR_MIX_MAN = 0.5`, ...hover];
}
