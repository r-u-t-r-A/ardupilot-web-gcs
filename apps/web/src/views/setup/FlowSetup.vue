<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';

const link = useLinkStore();
const ps = useParamsStore();
const enabled = computed(() => !!ps.params.get('FLOW_TYPE')?.value);
const f = computed(() => (enabled.value ? link.vehicle?.flow : undefined));
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.flow') }}</h2>
    <div class="live">
      <h3>{{ $t('setup.sensor.live') }}</h3>
      <template v-if="f">
        <div class="q">
          <span>{{ $t('setup.sensor.flowQuality') }}</span>
          <span class="bar"><span :style="{ width: `${(f.quality / 255) * 100}%` }" /></span>
          <span class="mono">{{ f.quality }}/255</span>
        </div>
        <dl>
          <dt>{{ $t('setup.sensor.flowRate') }}</dt><dd class="mono">x {{ f.rateX.toFixed(3) }} · y {{ f.rateY.toFixed(3) }}</dd>
          <dt>{{ $t('setup.sensor.flowComp') }}</dt><dd class="mono">x {{ f.compX.toFixed(3) }} · y {{ f.compY.toFixed(3) }}</dd>
          <dt>{{ $t('setup.sensor.groundDistance') }}</dt><dd class="mono">{{ f.groundDistance < 0 ? '—' : `${f.groundDistance.toFixed(2)} m` }}</dd>
        </dl>
      </template>
      <p v-else class="muted">{{ enabled ? $t('setup.sensor.noData') : $t('setup.sensor.enableHint') }}</p>
    </div>
    <ParamList :names="['FLOW_TYPE', 'FLOW_ORIENT_YAW', 'FLOW_FXSCALER', 'FLOW_FYSCALER', 'FLOW_POS_X', 'FLOW_POS_Y', 'FLOW_POS_Z', 'FLOW_ADDR', 'FLOW_HGT_OVR']" />
  </section>
  <section v-if="enabled" class="card">
    <h2>{{ $t('setup.sensor.ekfTitle') }}</h2>
    <p class="muted">{{ $t('setup.sensor.ekfIntro') }}</p>
    <ParamList :names="['EK3_SRC1_POSXY', 'EK3_SRC1_VELXY', 'EK3_SRC1_POSZ', 'EK3_SRC1_VELZ']" />
  </section>
</template>

<style scoped>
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
.q {
  display: grid;
  grid-template-columns: 5rem 1fr 4.5rem;
  gap: 0.6rem;
  align-items: center;
  font-size: 0.85rem;
  margin-bottom: 0.5rem;
}
.bar {
  height: 0.6rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
}
.bar > span {
  display: block;
  height: 100%;
  background: var(--ok);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.3rem 1rem;
  margin: 0;
  font-size: 0.85rem;
}
dt {
  color: var(--muted);
}
dd {
  margin: 0;
}
.mono {
  font-family: var(--mono);
}
</style>
