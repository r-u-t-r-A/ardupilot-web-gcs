import { computed } from 'vue';
import { motorLayout, motorOutputs } from '@gcs/vehicle';
import { useParamsStore } from '../../stores/params.ts';

/**
 * The connected multicopter's (or QuadPlane's) motor layout, from FRAME_CLASS/FRAME_TYPE
 * (Q_FRAME_CLASS/Q_FRAME_TYPE). With `staged`, values waiting in the pending bar win, so the
 * frame screen previews a change before it is written.
 */
export function useMotorLayout(staged = false) {
  const ps = useParamsStore();
  const prefix = computed(() => (ps.params.has('FRAME_CLASS') ? '' : ps.params.get('Q_ENABLE')?.value ? 'Q_' : undefined));
  const value = (name: string) => (staged && ps.pending.has(name) ? ps.pending.get(name) : ps.params.get(name)?.value);
  const frameClass = computed(() => (prefix.value === undefined ? undefined : value(`${prefix.value}FRAME_CLASS`)));
  const frameType = computed(() => (prefix.value === undefined ? undefined : value(`${prefix.value}FRAME_TYPE`)));
  const layout = computed(() => (frameClass.value ? motorLayout(frameClass.value, frameType.value ?? 0) : undefined));
  const preview = computed(() => staged && prefix.value !== undefined && ['FRAME_CLASS', 'FRAME_TYPE'].some((n) => ps.pending.has(`${prefix.value}${n}`)));
  /** Motor number -> output (1-based), from SERVOx_FUNCTION. */
  const outputs = computed(() =>
    layout.value ? motorOutputs((n) => ps.params.get(n)?.value, layout.value.motors.map((m) => m.number)) : new Map<number, number>(),
  );
  return { frameClass, frameType, layout, preview, outputs };
}

export const MOTOR_DIAGRAMS_URL = 'https://ardupilot.org/copter/docs/connect-escs-and-motors.html#motor-order-diagrams';
