<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { BATTERY_CELL_VOLTS, afterFirstFlight, formatParamValue, initialParams, storedValue, type BatteryType } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import { useTuningPrefix } from './prefix.ts';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
const { quadplane } = useTuningPrefix();

// Mission Planner's defaults: 9" props, 4S LiPo
const prop = ref(9);
const cells = ref(4);
const battery = ref<BatteryType>('LiPo');
const cellMax = ref(4.2);
const cellMin = ref(3.3);
const tmotor = ref(false);
const suggested = ref(false);
watch(battery, (b) => ([cellMax.value, cellMin.value] = BATTERY_CELL_VOLTS[b]));

interface Row { name: string; current?: number; value: number; selected: boolean; differs: boolean }
const rows = ref<Row[]>([]);
const error = ref('');
const ctx = () => ({ has: (n: string) => ps.params.has(n), quadplane: quadplane.value });

function calculate() {
  error.value = '';
  result.value = undefined;
  try {
    const p = initialParams({ propInches: prop.value, cells: cells.value, cellMaxVolts: cellMax.value, cellMinVolts: cellMin.value, tmotor: tmotor.value, suggested: suggested.value }, ctx());
    rows.value = [...p].map(([name, value]) => {
      const cur = ps.params.get(name);
      const differs = !cur || storedValue(cur.type, value) !== storedValue(cur.type, cur.value);
      return { name, current: cur?.value, value, differs, selected: !!cur && differs };
    });
  } catch (e) {
    rows.value = [];
    error.value = e instanceof Error ? e.message : String(e);
  }
}
const fmt = (name: string, v?: number) => {
  if (v === undefined) return '—';
  const p = ps.params.get(name);
  return p ? formatParamValue(p.type, v) : String(Number(v.toPrecision(6)));
};
const selected = computed(() => rows.value.filter((r) => r.selected));

const writing = ref(false);
const result = ref<{ written: number; failed: string[] }>();
async function write() {
  writing.value = true;
  const failed: string[] = [];
  let written = 0;
  for (const r of selected.value) {
    try {
      await link.call('setParam', r.name, r.value);
      written++;
      if (ps.meta[r.name]?.rebootRequired) ps.rebootNeeded = true;
    } catch (e) {
      failed.push(`${r.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  result.value = { written, failed };
  writing.value = false;
  calculate(); // refresh "current" against what the vehicle now holds
  result.value = { written, failed };
}
const guidance = computed(() => afterFirstFlight(ctx()));
</script>

<template>
  <section class="card">
    <h2>{{ $t('tune.initialTitle') }}</h2>
    <p class="muted">{{ $t('tune.initialIntro') }}</p>
    <div class="inputs">
      <label>{{ $t('tune.prop') }} <input v-model.number="prop" type="number" min="1" max="60" step="0.5" /></label>
      <label>{{ $t('tune.cells') }} <input v-model.number="cells" type="number" min="1" max="24" step="1" /></label>
      <label>{{ $t('tune.battery') }}
        <select v-model="battery"><option value="LiPo">LiPo</option><option value="LiPoHV">LiPo HV</option><option value="LiIon">Li-ion</option></select>
      </label>
      <label>{{ $t('tune.cellMax') }} <input v-model.number="cellMax" type="number" step="0.01" /></label>
      <label>{{ $t('tune.cellMin') }} <input v-model.number="cellMin" type="number" step="0.01" /></label>
    </div>
    <label class="check"><input v-model="tmotor" type="checkbox" /> {{ $t('tune.tmotor') }}</label>
    <label class="check"><input v-model="suggested" type="checkbox" :disabled="quadplane" /> {{ $t('tune.suggested') }}</label>
    <div><button class="primary" @click="calculate">{{ $t('tune.calculate') }}</button></div>
    <p v-if="error" class="err">{{ error }}</p>
  </section>

  <section v-if="rows.length" class="card">
    <h2>{{ $t('tune.compare') }}</h2>
    <table>
      <thead><tr><th /><th>{{ $t('params.colName') }}</th><th>{{ $t('params.compareCurrent') }}</th><th>{{ $t('tune.new') }}</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.name" :class="{ same: !r.differs, missing: r.current === undefined }">
          <td><input v-model="r.selected" type="checkbox" :disabled="r.current === undefined" :aria-label="r.name" /></td>
          <td class="mono" :title="ps.meta[r.name]?.displayName">{{ r.name }}</td>
          <td class="mono">{{ r.current === undefined ? $t('params.notOnVehicle') : fmt(r.name, r.current) }}</td>
          <td class="mono new">{{ fmt(r.name, r.value) }}</td>
        </tr>
      </tbody>
    </table>
    <div class="actions">
      <button class="primary" :disabled="!selected.length || writing" @click="write">
        {{ writing ? $t('tune.writing') : $t('tune.write', selected.length) }}
      </button>
    </div>
    <div v-if="result" class="result">
      <p :class="result.failed.length ? 'err' : 'ok-text'">{{ $t('tune.written', { n: result.written }) }}</p>
      <ul v-if="result.failed.length" class="err"><li v-for="f in result.failed" :key="f">{{ f }}</li></ul>
      <p>{{ $t('tune.afterFlight') }}</p>
      <ul><li v-for="g in guidance" :key="g" class="mono">{{ g }}</li></ul>
    </div>
    <p class="muted small">
      {{ $t('tune.guide') }}
      <a href="https://ardupilot.org/copter/docs/tuning-process-instructions.html" target="_blank" rel="noopener">ardupilot.org</a>
    </p>
  </section>
</template>

<style scoped>
.inputs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
  gap: 0.6rem 1rem;
  margin: 0.75rem 0;
}
.inputs label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.8rem;
  color: var(--muted);
}
.check {
  margin: 0.25rem 0;
  font-size: 0.875rem;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 0.85rem;
}
th {
  text-align: left;
  color: var(--muted);
  font-weight: 500;
  font-size: 0.72rem;
  text-transform: uppercase;
  padding: 0.3rem 0.5rem;
}
td {
  padding: 0.3rem 0.5rem;
  border-top: 1px solid var(--border);
}
.mono {
  font-family: var(--mono);
  font-size: 0.8rem;
}
.new {
  color: var(--accent);
}
tr.same,
tr.missing {
  opacity: 0.5;
}
.actions {
  margin: 0.75rem 0;
}
.result ul {
  margin: 0.25rem 0 0.75rem;
}
.ok-text {
  color: var(--ok);
}
.err {
  color: var(--error);
}
.small {
  font-size: 0.8rem;
}
</style>
