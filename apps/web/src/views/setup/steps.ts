import { computed } from 'vue';
import { useParamsStore } from '../../stores/params.ts';
import { useLinkStore } from '../../stores/link.ts';

export type StepStatus = 'ok' | 'todo' | 'warn' | 'na' | '';

export interface SetupStep {
  key: string;
  status: StepStatus;
}

/**
 * Setup steps with a status worked out from the vehicle's parameters, so the list shows
 * what still needs doing (Mission Planner leaves this to the user).
 */
export function useSetupSteps() {
  const ps = useParamsStore();
  const link = useLinkStore();
  const v = (n: string) => ps.params.get(n)?.value;
  const has = (n: string) => ps.params.has(n);

  return computed<SetupStep[]>(() => {
    const fw = link.vehicle?.firmware;
    const frameParam = has('FRAME_CLASS') ? 'FRAME_CLASS' : v('Q_ENABLE') ? 'Q_FRAME_CLASS' : undefined;
    const accelZero = ['X', 'Y', 'Z'].every((a) => v(`INS_ACCOFFS_${a}`) === 0);
    const hasCompass = (v('COMPASS_DEV_ID') ?? 0) !== 0 || (v('COMPASS_DEV_ID2') ?? 0) !== 0;
    const compassZero = ['X', 'Y', 'Z'].every((a) => v(`COMPASS_OFS_${a}`) === 0);
    const radioDefault = [1, 2, 3, 4].every((n) => v(`RC${n}_MIN`) === 1100 && v(`RC${n}_MAX`) === 1900);
    const isMulti = fw === 'copter' || (fw === 'plane' && !!v('Q_ENABLE'));
    const rangefinders = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A'].map((n) => `RNGFND${n}_TYPE`).filter(has);
    const sensor = (present: boolean, enabled: boolean): StepStatus => (!present ? 'na' : enabled ? 'ok' : '');
    return [
      { key: 'frame', status: !frameParam ? 'na' : v(frameParam) === 0 ? 'todo' : 'ok' },
      { key: 'accel', status: !has('INS_ACCOFFS_X') ? '' : accelZero ? 'todo' : 'ok' },
      { key: 'compass', status: !hasCompass ? 'na' : compassZero ? 'todo' : 'ok' },
      { key: 'radio', status: !has('RC1_MIN') ? '' : radioDefault ? 'todo' : 'ok' },
      { key: 'servo', status: '' },
      { key: 'modes', status: '' },
      { key: 'failsafe', status: '' },
      { key: 'battery', status: !has('BATT_MONITOR') ? '' : v('BATT_MONITOR') === 0 ? 'warn' : 'ok' },
      { key: 'serial', status: '' },
      { key: 'rangefinder', status: sensor(rangefinders.length > 0, rangefinders.some((n) => v(n))) },
      { key: 'airspeed', status: sensor(has('ARSPD_TYPE') || has('ARSPD_ENABLE'), !!v('ARSPD_TYPE') && v('ARSPD_ENABLE') !== 0) },
      { key: 'flow', status: sensor(has('FLOW_TYPE'), !!v('FLOW_TYPE')) },
      { key: 'esc', status: isMulti ? '' : 'na' },
      { key: 'motors', status: isMulti ? '' : 'na' },
    ];
  });
}
