import { computed } from 'vue';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';

/** Multicopter attitude/position parameter prefixes: ATC_/PSC_/MOT_, or Q_A_/Q_P_/Q_M_ on a QuadPlane. */
export function useTuningPrefix() {
  const link = useLinkStore();
  const ps = useParamsStore();
  const quadplane = computed(() => link.vehicle?.firmware === 'plane' && !!ps.params.get('Q_ENABLE')?.value);
  const supported = computed(() => link.vehicle?.firmware === 'copter' || quadplane.value);
  return {
    quadplane,
    supported,
    atc: computed(() => (quadplane.value ? 'Q_A' : 'ATC')),
    psc: computed(() => (quadplane.value ? 'Q_P' : 'PSC')),
    mot: computed(() => (quadplane.value ? 'Q_M' : 'MOT')),
    /** First of the candidate names the vehicle has (names changed between firmware versions). */
    pick: (...names: string[]) => names.find((n) => ps.params.has(n)),
  };
}
