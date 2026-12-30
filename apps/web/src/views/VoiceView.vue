<script setup lang="ts">
import { computed } from 'vue';
import { MAV_SYS_STATUS_SENSOR } from '@gcs/mavlink';
import { CALLOUT_LIMITS as L, CALLOUT_VALUES, hasAirspeedSensor, lowAirspeed, modeList, SPEED_UNITS, type CalloutValue } from '@gcs/vehicle';
import EditInput from '../components/EditInput.vue';
import { useCalloutsStore } from '../stores/callouts.ts';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { speechBlocked, speechLanguage, speechSupported, spoken, testVoice, voice, voices } from '../speech.ts';

const callouts = useCalloutsStore();
const link = useLinkStore();
const ps = useParamsStore();
const s = computed(() => callouts.settings);

// Without a vehicle: plane, which these callouts are mainly for
const firmware = computed(() => (link.vehicle && link.vehicle.firmware !== 'unknown' ? link.vehicle.firmware : 'plane'));
const modes = computed(() => s.value.modes[firmware.value] ?? []);
function toggleMode(m: number, on: boolean) {
  s.value.modes[firmware.value] = on ? [...modes.value, m] : modes.value.filter((x) => x !== m);
}
function toggleValue(v: CalloutValue, on: boolean) {
  s.value.values = CALLOUT_VALUES.filter((x) => (x === v ? on : s.value.values.includes(x)));
}
const checked = (ev: Event) => (ev.target as HTMLInputElement).checked;
/** Out-of-range input is clamped; an emptied field goes back to what it was. */
function number(ev: Event, l: { min: number; max: number }, old: number): number {
  const el = ev.target as HTMLInputElement;
  return el.value === '' || !Number.isFinite(el.valueAsNumber) ? old : Math.min(l.max, Math.max(l.min, el.valueAsNumber));
}

const sensor = computed(() => {
  const v = link.vehicle;
  if (!v) return undefined;
  if (!hasAirspeedSensor(v)) return 'none';
  return v.sensors.health & MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_SENSOR_DIFFERENTIAL_PRESSURE ? 'ok' : 'unhealthy';
});
const limit = computed(() => lowAirspeed(s.value.low, (n) => ps.params.get(n)?.value));
const limitText = computed(() => (limit.value === undefined ? undefined : (limit.value * SPEED_UNITS[s.value.unit]).toFixed(1)));
</script>

<template>
  <div class="voice-view">
    <section class="card">
      <h2>{{ $t('voice.heading') }}</h2>
      <p v-if="!speechSupported" class="warn">{{ $t('alerts.voiceUnsupported') }}</p>
      <p v-else-if="speechBlocked" class="warn">{{ $t('alerts.voiceBlocked') }}</p>
      <p v-if="speechLanguage !== $i18n.locale" class="warn">{{ $t('voice.noVoice') }}</p>
      <div class="fields">
        <label>
          {{ $t('voice.voice') }}
          <select v-model="voice.voice">
            <option value="">{{ $t('voice.defaultVoice') }}</option>
            <option v-for="v in voices" :key="v.voiceURI" :value="v.voiceURI">{{ v.name }} ({{ v.lang }})</option>
          </select>
        </label>
        <label>{{ $t('voice.rate') }} <input v-model.number="voice.rate" type="range" min="0.5" max="2" step="0.1" /></label>
        <label>{{ $t('voice.volume') }} <input v-model.number="voice.volume" type="range" min="0" max="1" step="0.05" /></label>
      </div>
      <div class="row">
        <label class="check"><input v-model="voice.muted" type="checkbox" /> {{ $t('alerts.mute') }}</label>
        <button :disabled="!speechSupported || voice.muted" @click="testVoice(spoken('voice.test'))">{{ $t('alerts.testVoice') }}</button>
      </div>
    </section>

    <section class="card">
      <h2>{{ $t('voice.callouts') }}</h2>
      <p>{{ $t('voice.intro') }}</p>
      <div class="row">
        <label class="check"><input v-model="s.enabled" type="checkbox" /> {{ $t('voice.enabled') }}</label>
        <label class="check"><input v-model="s.armedOnly" type="checkbox" /> {{ $t('voice.armedOnly') }}</label>
      </div>
      <p v-if="sensor" :class="{ warn: sensor !== 'ok' }">{{ $t(`voice.sensor.${sensor}`) }}</p>

      <fieldset>
        <legend>{{ $t('voice.values') }}</legend>
        <label v-for="v in CALLOUT_VALUES" :key="v" class="check">
          <input type="checkbox" :checked="s.values.includes(v)" @change="toggleValue(v, checked($event))" /> {{ $t(`voice.value.${v}`) }}
        </label>
      </fieldset>
      <fieldset>
        <legend>{{ $t('voice.modes', { vehicle: firmware }) }}</legend>
        <label v-for="[m, name] in modeList(firmware)" :key="m" class="check">
          <input type="checkbox" :checked="modes.includes(m)" @change="toggleMode(m, checked($event))" /> {{ name }}
        </label>
      </fieldset>
      <div class="fields">
        <label>{{ $t('voice.interval') }} <EditInput type="number" v-bind="L.interval" :value="s.interval" @change="s.interval = number($event, L.interval, s.interval)" /></label>
        <label>{{ $t('voice.change') }} <EditInput type="number" v-bind="L.change" :value="s.change" @change="s.change = number($event, L.change, s.change)" /></label>
        <label>
          {{ $t('voice.unit') }}
          <select v-model="s.unit">
            <option v-for="(_, u) in SPEED_UNITS" :key="u" :value="u">{{ $t(`voice.units.${u}`) }}</option>
          </select>
        </label>
      </div>
    </section>

    <section class="card">
      <h2>{{ $t('voice.low') }}</h2>
      <p>{{ $t('voice.lowIntro') }}</p>
      <label class="check"><input v-model="s.low.enabled" type="checkbox" /> {{ $t('voice.lowEnabled') }}</label>
      <div class="fields">
        <label>
          {{ $t('voice.lowSource') }}
          <select v-model="s.low.source">
            <option v-for="x in ['min', 'stall', 'manual']" :key="x" :value="x">{{ $t(`voice.source.${x}`) }}</option>
          </select>
        </label>
        <label v-if="s.low.source === 'manual'">{{ $t('voice.lowSpeed') }} <EditInput type="number" v-bind="L.lowSpeed" :value="s.low.speed" @change="s.low.speed = number($event, L.lowSpeed, s.low.speed)" /></label>
        <label v-else>{{ $t('voice.lowMargin') }} <EditInput type="number" v-bind="L.lowMargin" :value="s.low.margin" @change="s.low.margin = number($event, L.lowMargin, s.low.margin)" /></label>
        <label>{{ $t('voice.lowInterval') }} <EditInput type="number" v-bind="L.lowInterval" :value="s.low.interval" @change="s.low.interval = number($event, L.lowInterval, s.low.interval)" /></label>
      </div>
      <p v-if="limitText" class="limit">{{ $t('voice.limit', { n: limitText, unit: $t(`voice.units.${s.unit}`) }) }}</p>
      <p v-else-if="ps.state === 'ready'" class="limit warn">{{ $t('voice.noLimit') }}</p>
    </section>

    <section class="card">
      <h2>{{ $t('voice.announce') }}</h2>
      <p>{{ $t('voice.announceIntro') }}</p>
      <div class="column">
        <label v-for="k in (['mode', 'arm', 'link', 'status'] as const)" :key="k" class="check">
          <input v-model="s.announce[k]" type="checkbox" /> {{ $t(`voice.announcement.${k}`) }}
        </label>
      </div>
    </section>
    <div><button @click="callouts.reset()">{{ $t('voice.defaults') }}</button></div>
  </div>
</template>

<style scoped>
.voice-view {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  max-width: 60rem;
}
p {
  margin: 0 0 0.75rem;
}
.warn {
  color: var(--warn);
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.5rem;
  margin-bottom: 0.75rem;
}
.column {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.fields,
fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 0.75rem 1.25rem;
  margin: 0.75rem 0;
  font-size: 0.875rem;
}
fieldset {
  gap: 0.35rem 1rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
}
legend {
  color: var(--muted);
}
.fields label {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.25rem;
}
.limit {
  font-weight: 600;
  margin: 0;
}
</style>
