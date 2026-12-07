<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_SENSOR_ORIENTATION } from '@gcs/mavlink';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';

const { t, te } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
/** Instances 1-9 then A, as ArduPilot names them. */
const instances = computed(() => ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'A'].filter((n) => ps.params.has(`RNGFND${n}_TYPE`)));
const active = ref('1');
watch(instances, (list) => {
  if (!list.includes(active.value)) active.value = list.find((n) => ps.params.get(`RNGFND${n}_TYPE`)?.value) ?? list[0] ?? '1';
}, { immediate: true });
const configured = (n: string) => !!ps.params.get(`RNGFND${n}_TYPE`)?.value;
// 4.6 and earlier: MIN_CM/MAX_CM in cm; 4.7: MIN/MAX in metres. ParamList skips names the vehicle lacks.
const names = computed(() => ['TYPE', 'ORIENT', 'MIN_CM', 'MIN', 'MAX_CM', 'MAX', 'GNDCLEAR', 'GNDCLR', 'SCALING', 'OFFSET', 'PIN', 'ADDR', 'FUNCTION', 'STOP_PIN', 'RMETRIC', 'PWRRNG', 'RECV_ID', 'POS_X', 'POS_Y', 'POS_Z'].map((s) => `RNGFND${active.value}_${s}`));
/** ArduPilot numbers DISTANCE_SENSOR ids from 0 in instance order. */
const reading = computed(() => link.vehicle?.rangefinders.find((r) => r.id === instances.value.indexOf(active.value)));
const orientName = (o: number) => (te(`setup.sensor.orient.${o}`) ? t(`setup.sensor.orient.${o}`) : ((MAV_SENSOR_ORIENTATION as unknown as Record<number, string>)[o] ?? String(o)).replace('MAV_SENSOR_ROTATION_', ''));
const pct = computed(() => {
  const r = reading.value;
  return r && r.max > r.min ? Math.min(100, Math.max(0, ((r.distance - r.min) / (r.max - r.min)) * 100)) : 0;
});
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.rangefinder') }}</h2>
    <div class="tabs">
      <button v-for="n in instances" :key="n" :class="{ active: n === active }" @click="active = n">
        {{ $t('setup.sensor.instance', { n }) }}<span v-if="configured(n)" class="dot" :title="$t('setup.sensor.configured')" />
      </button>
    </div>
    <div class="live" :class="{ off: !reading }">
      <h3>{{ $t('setup.sensor.live') }}</h3>
      <template v-if="reading">
        <div class="big">{{ reading.distance.toFixed(2) }} m</div>
        <div class="bar"><div :style="{ width: `${pct}%` }" /></div>
        <dl>
          <dt>{{ $t('setup.sensor.range') }}</dt><dd>{{ reading.min.toFixed(2) }} – {{ reading.max.toFixed(2) }} m</dd>
          <dt>{{ $t('setup.sensor.orientation') }}</dt><dd>{{ orientName(reading.orientation) }}</dd>
          <dt v-if="reading.quality > 0">{{ $t('setup.sensor.quality') }}</dt><dd v-if="reading.quality > 0">{{ reading.quality }} %</dd>
        </dl>
      </template>
      <p v-else class="muted">{{ configured(active) ? $t('setup.sensor.noData') : $t('setup.sensor.enableHint') }}</p>
    </div>
    <ParamList :names="names" />
  </section>
</template>

<style scoped>
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
}
.tabs button {
  background: transparent;
  border-color: transparent;
}
.tabs button.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.dot {
  display: inline-block;
  width: 0.45rem;
  height: 0.45rem;
  border-radius: 50%;
  background: var(--ok);
  margin-left: 0.4rem;
  vertical-align: middle;
}
.live {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.75rem;
  margin-bottom: 0.75rem;
}
.live h3 {
  margin: 0 0 0.4rem;
  font-size: 0.8rem;
  color: var(--muted);
  font-weight: 500;
}
.big {
  font-size: 1.8rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.bar {
  height: 0.5rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
  margin: 0.4rem 0 0.6rem;
}
.bar > div {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.2rem 1rem;
  margin: 0;
  font-size: 0.85rem;
}
dt {
  color: var(--muted);
}
dd {
  margin: 0;
}
</style>
