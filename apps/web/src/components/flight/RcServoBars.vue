<script setup lang="ts">
import { computed } from 'vue';
import type { ParamMetaMap } from '@gcs/param-meta';
import type { Param, VehicleState } from '@gcs/vehicle';

const props = defineProps<{
  vehicle: VehicleState | null;
  params: ReadonlyMap<string, Param>;
  meta: ParamMetaMap;
  kind: 'rc' | 'servo';
}>();

const MIN = 800;
const MAX = 2200;
const pct = (us: number) => Math.min(100, Math.max(0, ((us - MIN) / (MAX - MIN)) * 100));
const pv = (name: string) => props.params.get(name)?.value;

/** What each RC channel does, from RCMAP_*, FLTMODE_CH and RCn_OPTION (when params are loaded). */
const rcRoles = computed(() => {
  const roles = new Map<number, string>();
  const map: [string, string][] = [['RCMAP_ROLL', 'Roll'], ['RCMAP_PITCH', 'Pitch'], ['RCMAP_THROTTLE', 'Throttle'], ['RCMAP_YAW', 'Yaw']];
  for (const [p, label] of map) {
    const ch = pv(p);
    if (ch) roles.set(ch, label);
  }
  const fm = pv('FLTMODE_CH') ?? pv('MODE_CH');
  if (fm) roles.set(fm, 'Flight mode');
  for (let ch = 1; ch <= 16; ch++) {
    const opt = pv(`RC${ch}_OPTION`);
    if (opt && !roles.has(ch)) roles.set(ch, props.meta[`RC${ch}_OPTION`]?.values?.find(([v]) => v === opt)?.[1] ?? `Option ${opt}`);
  }
  return roles;
});

const rows = computed(() => {
  const v = props.vehicle;
  if (!v) return [];
  if (props.kind === 'rc') {
    return v.rc.channels.map((us, i) => ({ n: i + 1, us, label: rcRoles.value.get(i + 1) ?? '' }));
  }
  return v.servo.map((us, i) => {
    const fn = pv(`SERVO${i + 1}_FUNCTION`);
    const label = fn === undefined ? '' : fn === 0 ? 'Disabled' : props.meta[`SERVO${i + 1}_FUNCTION`]?.values?.find(([x]) => x === fn)?.[1] ?? `Function ${fn}`;
    return { n: i + 1, us, label };
  });
});
</script>

<template>
  <div class="bars">
    <p v-if="!rows.length" class="muted">{{ kind === 'rc' ? $t('flight.noRc') : $t('flight.noServo') }}</p>
    <div v-for="r in rows" :key="r.n" class="bar-row" :class="{ off: !r.us }">
      <span class="n">{{ kind === 'rc' ? 'RC' : 'S' }}{{ r.n }}</span>
      <span class="label" :title="r.label">{{ r.label }}</span>
      <span class="track"><span class="fill" :style="{ width: `${pct(r.us)}%` }" /><span class="mid" /></span>
      <span class="us">{{ r.us || '—' }}</span>
    </div>
  </div>
</template>

<style scoped>
.bars {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(19rem, 1fr));
  gap: 0.3rem 1.5rem;
  font-size: 0.8rem;
}
.bar-row {
  display: grid;
  grid-template-columns: 2.4rem 6.5rem 1fr 2.8rem;
  gap: 0.5rem;
  align-items: center;
}
.bar-row.off {
  opacity: 0.4;
}
.n {
  font-family: var(--mono);
  color: var(--muted);
}
.label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.track {
  position: relative;
  height: 0.7rem;
  background: var(--border);
  border-radius: 0.2rem;
  overflow: hidden;
}
.fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--accent);
  transition: width 0.1s linear;
}
.mid {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--muted);
}
.us {
  font-family: var(--mono);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>
