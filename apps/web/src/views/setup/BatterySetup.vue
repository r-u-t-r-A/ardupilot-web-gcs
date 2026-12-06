<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatParamValue, hasBatteryMonitor } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';

const link = useLinkStore();
const ps = useParamsStore();
const v = computed(() => link.vehicle);
const monitor = computed(() => ps.params.get('BATT_MONITOR')?.value ?? 0);
const live = computed(() => !!v.value && hasBatteryMonitor(v.value));

// Calibration helper (as Mission Planner's): scale the multiplier by measured / reported.
const measuredV = ref<number>();
const measuredA = ref<number>();
const newVoltMult = computed(() => {
  const mult = ps.params.get('BATT_VOLT_MULT')?.value;
  const reading = v.value?.battery.voltage;
  if (!mult || !reading || !measuredV.value) return undefined;
  return (mult * measuredV.value) / reading;
});
const newAmpPerVolt = computed(() => {
  const apv = ps.params.get('BATT_AMP_PERVLT')?.value;
  const reading = v.value?.battery.current;
  if (!apv || !reading || !measuredA.value) return undefined;
  return (apv * measuredA.value) / reading;
});
const fmt = (name: string, x: number) => formatParamValue(ps.params.get(name)!.type, x);
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.battery') }}</h2>
    <p v-if="monitor === 0" class="warn-text">{{ $t('setup.battery.disabled') }}</p>
    <ParamList :names="['BATT_MONITOR', 'BATT_CAPACITY', 'BATT_VOLT_PIN', 'BATT_CURR_PIN', 'BATT_VOLT_MULT', 'BATT_AMP_PERVLT', 'BATT_AMP_OFFSET', 'BATT_ARM_VOLT', 'BATT_ARM_MAH']" />
  </section>
  <section v-if="monitor !== 0" class="card">
    <h2>{{ $t('setup.battery.calibrate') }}</h2>
    <p v-if="!live" class="muted">{{ $t('setup.battery.noReading') }}</p>
    <div v-else class="cal">
      <div>
        <span class="muted">{{ $t('setup.battery.reported') }}</span>
        <strong>{{ v!.battery.voltage.toFixed(2) }} V · {{ v!.battery.current.toFixed(2) }} A</strong>
      </div>
      <label>
        {{ $t('setup.battery.measuredV') }}
        <input v-model.number="measuredV" type="number" step="0.01" min="0" />
      </label>
      <button :disabled="newVoltMult === undefined" @click="ps.pending.set('BATT_VOLT_MULT', newVoltMult!)">
        {{ newVoltMult === undefined ? $t('setup.battery.setMult') : $t('setup.battery.setMultTo', { v: fmt('BATT_VOLT_MULT', newVoltMult) }) }}
      </button>
      <label v-if="ps.params.has('BATT_AMP_PERVLT')">
        {{ $t('setup.battery.measuredA') }}
        <input v-model.number="measuredA" type="number" step="0.01" min="0" />
      </label>
      <button v-if="ps.params.has('BATT_AMP_PERVLT')" :disabled="newAmpPerVolt === undefined" @click="ps.pending.set('BATT_AMP_PERVLT', newAmpPerVolt!)">
        {{ newAmpPerVolt === undefined ? $t('setup.battery.setApv') : $t('setup.battery.setApvTo', { v: fmt('BATT_AMP_PERVLT', newAmpPerVolt) }) }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.cal {
  display: grid;
  grid-template-columns: auto auto;
  gap: 0.6rem 1rem;
  align-items: center;
  justify-content: start;
}
.cal > div {
  grid-column: 1 / -1;
  display: flex;
  gap: 0.75rem;
}
label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
}
input {
  width: 7rem;
}
.warn-text {
  color: var(--warn);
}
</style>
