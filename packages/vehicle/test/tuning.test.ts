import { describe, expect, it } from 'vitest';
import { afterFirstFlight, calcValues, initialParams, roundHalfEven, roundTo } from '../src/index.ts';
import golden from './fixtures/initial-params-golden.json';

const KEYS = [
  'acro_yaw_p', 'atc_accel_p_max', 'atc_accel_r_max', 'atc_accel_y_max', 'ins_gyro_filter', 'atc_rat_pit_fltd',
  'atc_rat_pit_flte', 'atc_rat_pit_fltt', 'atc_rat_rll_fltd', 'atc_rat_rll_flte', 'atc_rat_rll_fltt', 'atc_rat_yaw_fltd',
  'atc_rat_yaw_flte', 'atc_rat_yaw_fltt', 'atc_thr_mix_man', 'ins_accel_filter', 'mot_thst_expo', 'mot_thst_hover',
  'batt_arm_volt', 'batt_crt_volt', 'batt_low_volt', 'mot_bat_volt_max', 'mot_bat_volt_min',
] as const;

describe('initial parameter calculator', () => {
  it('matches Mission Planner (its own code compiled with Mono) for 156 prop/battery combinations', () => {
    for (const g of golden as { in: number[]; out: number[] }[]) {
      const [propInches, cells, cellMaxVolts, cellMinVolts] = g.in;
      const v = calcValues({ propInches, cells, cellMaxVolts, cellMinVolts });
      KEYS.forEach((k, i) => expect(v[k], `${k} for ${g.in.join('/')}`).toBeCloseTo(g.out[i], 9));
    }
  });

  it('rounds like .NET', () => {
    expect(roundHalfEven(2.5)).toBe(2);
    expect(roundHalfEven(3.5)).toBe(4);
    expect(roundHalfEven(-2.5)).toBe(-2);
    expect(roundTo(27950, -2)).toBe(28000);
    expect(roundTo(27949, -2)).toBe(27900);
  });

  it('names parameters for the connected vehicle', () => {
    const modern = new Set(['ATC_ACCEL_P_MAX', 'ATC_RAT_PIT_FLTD', 'PSC_ACCZ_P']);
    const p = initialParams({ propInches: 9, cells: 4, cellMaxVolts: 4.2, cellMinVolts: 3.3 }, { has: (n) => modern.has(n) });
    expect(p.get('ATC_ACCEL_P_MAX')).toBe(125900);
    expect(p.get('INS_GYRO_FILTER')).toBe(46);
    expect(p.get('ATC_RAT_RLL_FLTT')).toBe(23);
    expect(p.get('MOT_THST_EXPO')).toBe(0.58);
    expect(p.get('BATT_ARM_VOLT')).toBeCloseTo(14.7);
    expect(p.has('ATC_RAT_PIT_FILT')).toBe(false);
    expect(p.has('FENCE_ENABLE')).toBe(false);

    // Older firmware: ACC_*_MAX in deg/s/s (/100) and the single FILT per axis
    const old = initialParams({ propInches: 9, cells: 4, cellMaxVolts: 4.2, cellMinVolts: 3.3 }, { has: (n) => n === 'ATC_RAT_PIT_FILT' });
    expect(old.get('ATC_ACC_P_MAX')).toBe(1259);
    expect(old.get('ATC_RAT_YAW_FILT')).toBe(2);
    expect(old.has('ATC_RAT_PIT_FLTD')).toBe(false);

    // QuadPlane prefixes, T-motor, suggested settings (not for QuadPlanes)
    const q = initialParams({ propInches: 15, cells: 6, cellMaxVolts: 4.2, cellMinVolts: 3.3, tmotor: true, suggested: true }, { has: (n) => n.startsWith('Q_A_ACCEL') || n === 'Q_A_RAT_PIT_FLTD', quadplane: true });
    expect(q.get('Q_M_THST_EXPO')).toBe(0.2);
    expect(q.get('Q_M_PWM_MAX')).toBe(1940);
    expect(q.has('FENCE_ENABLE')).toBe(false);
    const s = initialParams({ propInches: 5, cells: 4, cellMaxVolts: 4.2, cellMinVolts: 3.3, suggested: true }, { has: (n) => modern.has(n) });
    expect(s.get('FENCE_RADIUS')).toBe(150);

    expect(() => initialParams({ propInches: 0, cells: 4, cellMaxVolts: 4.2, cellMinVolts: 3.3 }, { has: () => true })).toThrow(/Prop size/);
    expect(afterFirstFlight({ has: (n) => modern.has(n) })).toEqual(['ATC_THR_MIX_MAN = 0.5', 'PSC_ACCZ_P = MOT_THST_HOVER', 'PSC_ACCZ_I = 2 × MOT_THST_HOVER']);
    expect(afterFirstFlight({ has: (n) => n === 'PSC_D_ACC_P' })[1]).toBe('PSC_D_ACC_P = 0.1 × MOT_THST_HOVER');
  });
});
