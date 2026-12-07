<script setup lang="ts">
import { computed } from 'vue';
import { formatParamValue, storedValue } from '@gcs/vehicle';
import { useParamsStore } from '../../stores/params.ts';
import { useTuningPrefix } from './prefix.ts';

/**
 * Mission Planner's Basic Tuning (ConfigSimplePids + acsimplepids.xml): each slider sets one
 * parameter, and "relations" set others to that value times a multiplier. The XML's 3.x
 * names (RC_FEEL_RP, THR_MID, ACCEL_Z_P) are kept as fallbacks; current firmware uses the
 * first name of each list. Changes are staged and written together (Mission Planner writes
 * on every slider movement).
 */
const ps = useParamsStore();
const { atc, psc, mot, pick } = useTuningPrefix();

interface Slider {
  key: string;
  name?: string;
  min: number;
  max: number;
  relations: [string, number][];
}
const sliders = computed<Slider[]>(() => {
  const out: Slider[] = [];
  const rp = pick(`${atc.value}_RAT_RLL_P`, 'RATE_RLL_P');
  if (rp) {
    const base = rp.replace(/_P$/, '');
    out.push({ key: 'rp', name: rp, min: 0.08, max: 0.4, relations: [[`${base}_I`, 1], [base.replace('_RLL', '_PIT') + '_P', 1], [base.replace('_RLL', '_PIT') + '_I', 1]] });
  }
  const climb = pick(`${psc.value}_D_ACC_P`, `${psc.value}_ACCZ_P`, 'ACCEL_Z_P', 'THR_ACCEL_P');
  if (climb) {
    const tenth = climb.endsWith('_D_ACC_P') ? 0.1 : 1; // 4.7 gains are 10x smaller
    out.push({ key: 'climb', name: climb, min: 0.3 * tenth, max: 1 * tenth, relations: [[climb.replace(/_P$/, '_I'), 2]] });
  }
  const feel = pick(`${atc.value}_INPUT_TC`, 'RC_FEEL_RP');
  if (feel) out.push({ key: 'feel', name: feel, min: feel === 'RC_FEEL_RP' ? 0 : 0, max: feel === 'RC_FEEL_RP' ? 100 : 1, relations: [] });
  const hover = pick(`${mot.value}_THST_HOVER`, 'THR_MID');
  if (hover) out.push({ key: 'hover', name: hover, min: hover === 'THR_MID' ? 200 : 0.125, max: hover === 'THR_MID' ? 800 : 0.6875, relations: [] });
  return out;
});

const value = (n: string) => ps.pending.get(n) ?? ps.params.get(n)?.value ?? 0;
/** As Mission Planner: the documented range wins over the template's, widened to include the current value. */
function range(s: Slider): { min: number; max: number; step: number } {
  const r = ps.meta[s.name!]?.range;
  const cur = ps.params.get(s.name!)?.value ?? 0;
  const min = Math.min(r?.low ?? s.min, cur);
  const max = Math.max(r?.high ?? s.max, cur);
  return { min, max, step: ps.meta[s.name!]?.increment ?? (max - min) / 200 };
}
function stage(name: string, v: number) {
  const p = ps.params.get(name);
  if (!p) return;
  if (storedValue(p.type, v) === storedValue(p.type, p.value)) ps.pending.delete(name);
  else ps.pending.set(name, v);
}
function onInput(s: Slider, raw: string) {
  const v = Number(raw);
  stage(s.name!, v);
  for (const [rel, mult] of s.relations) stage(rel, v * mult);
}
const fmt = (n: string, v: number) => (ps.params.get(n) ? formatParamValue(ps.params.get(n)!.type, v) : String(v));
</script>

<template>
  <section class="card">
    <h2>{{ $t('tune.basicTitle') }}</h2>
    <p class="muted">{{ $t('tune.basicIntro') }}</p>
    <div v-for="s in sliders" :key="s.key" class="slider">
      <div class="head">
        <strong>{{ $t(`tune.slider.${s.key}.title`) }}</strong>
        <code>{{ s.name }}</code>
        <span class="val mono">{{ fmt(s.name!, value(s.name!)) }}</span>
      </div>
      <p class="muted small">{{ $t(`tune.slider.${s.key}.desc`) }}</p>
      <div class="row">
        <span class="lo">{{ $t(`tune.slider.${s.key}.low`) }}</span>
        <input
          type="range"
          :min="range(s).min"
          :max="range(s).max"
          :step="range(s).step"
          :value="value(s.name!)"
          :aria-label="$t(`tune.slider.${s.key}.title`)"
          @input="onInput(s, ($event.target as HTMLInputElement).value)"
        />
        <span class="hi">{{ $t(`tune.slider.${s.key}.high`) }}</span>
      </div>
      <p v-if="s.relations.length" class="rel muted small">
        {{ $t('tune.alsoSets') }}
        <span v-for="[r, m] in s.relations" :key="r" class="mono">{{ r }}{{ m !== 1 ? ` (×${m})` : '' }} = {{ fmt(r, value(r)) }}</span>
      </p>
    </div>
    <p v-if="!sliders.length" class="muted">{{ $t('setup.noneOnVehicle') }}</p>
  </section>
</template>

<style scoped>
.slider {
  padding: 0.75rem 0;
  border-bottom: 1px solid var(--border);
}
.head {
  display: flex;
  gap: 0.75rem;
  align-items: baseline;
}
.head code {
  color: var(--muted);
  font-size: 0.75rem;
}
.val {
  margin-left: auto;
  font-size: 1rem;
}
.row {
  display: grid;
  grid-template-columns: 7rem 1fr 7rem;
  gap: 0.75rem;
  align-items: center;
  font-size: 0.8rem;
  color: var(--muted);
}
.hi {
  text-align: right;
}
input[type='range'] {
  width: 100%;
  accent-color: var(--accent);
}
.rel span {
  margin-right: 0.75rem;
}
.small {
  font-size: 0.8rem;
  margin: 0.2rem 0 0.4rem;
}
.mono {
  font-family: var(--mono);
}
</style>
