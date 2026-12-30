<script setup lang="ts">
import { detectorStatus, hasAirspeedSensor, type Detector, type NumberSetting } from '@gcs/vehicle';
import EditInput from '../components/EditInput.vue';
import { useAlertsStore } from '../stores/alerts.ts';
import { useLinkStore } from '../stores/link.ts';
import { speechBlocked, speechSupported, spoken, testVoice, voice } from '../speech.ts';

const alerts = useAlertsStore();
const link = useLinkStore();

const status = (d: Detector) => {
  const v = link.vehicle;
  return v && detectorStatus(d, alerts.settings[d.id], { firmware: v.firmware, airspeedSensor: hasAirspeedSensor(v) });
};
/** Out-of-range input is clamped; an emptied field goes back to what it was. */
function setNumber(d: Detector, s: NumberSetting, ev: Event) {
  const el = ev.target as HTMLInputElement;
  const values = alerts.settings[d.id].values;
  if (el.value !== '' && Number.isFinite(el.valueAsNumber)) values[s.key] = Math.min(s.max, Math.max(s.min, el.valueAsNumber));
}
</script>

<template>
  <div class="alerts-view">
    <section class="card">
      <h2>{{ $t('alerts.heading') }}</h2>
      <p>{{ $t('alerts.intro') }}</p>
      <div class="voice">
        <label class="check"><input v-model="voice.muted" type="checkbox" :disabled="!speechSupported" /> {{ $t('alerts.mute') }}</label>
        <button :disabled="!speechSupported || voice.muted" @click="testVoice(spoken('alerts.voiceTest'))">{{ $t('alerts.testVoice') }}</button>
        <RouterLink to="/voice">{{ $t('voice.settings') }}</RouterLink>
        <span v-if="!speechSupported" class="warn">{{ $t('alerts.voiceUnsupported') }}</span>
        <span v-else-if="speechBlocked" class="warn">{{ $t('alerts.voiceBlocked') }}</span>
      </div>
    </section>

    <section v-for="d in alerts.detectors" :key="d.id" class="card" :data-detector="d.id">
      <h2>{{ $t(`alerts.detector.${d.id}.name`) }}</h2>
      <p>{{ $t(`alerts.detector.${d.id}.desc`) }}</p>
      <p v-if="status(d)" class="status" :class="{ warn: status(d) === 'reduced' || status(d) === 'noSensor' }">{{ $t(`alerts.status.${status(d)}`) }}</p>
      <div class="fields">
        <label>
          {{ $t('alerts.enabled') }}
          <select v-model="alerts.settings[d.id].enabled">
            <option v-for="e in ['auto', 'on', 'off']" :key="e" :value="e">{{ $t(`alerts.enable.${e}`) }}</option>
          </select>
        </label>
        <label>
          {{ $t('alerts.severity') }}
          <select v-model="alerts.settings[d.id].severity">
            <option v-for="l in ['warning', 'critical']" :key="l" :value="l">{{ $t(`alerts.level.${l}`) }}</option>
          </select>
        </label>
        <label class="check"><input v-model="alerts.settings[d.id].voice" type="checkbox" /> {{ $t('alerts.speak') }}</label>
      </div>
      <div class="fields numbers">
        <label v-for="s in d.settings" :key="s.key">
          {{ $t(`alerts.detector.${d.id}.settings.${s.key}`) }}
          <span class="num">
            <EditInput type="number" :min="s.min" :max="s.max" :step="s.step" :value="alerts.settings[d.id].values[s.key]" @change="setNumber(d, s, $event)" />
            <span class="muted">{{ s.unit }}</span>
          </span>
        </label>
      </div>
      <button @click="alerts.resetDetector(d.id)">{{ $t('alerts.defaults') }}</button>
    </section>
  </div>
</template>

<style scoped>
.alerts-view {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  max-width: 60rem;
}
p {
  margin: 0 0 0.75rem;
}
.voice {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 1rem;
}
.voice a {
  color: var(--accent);
}
.status {
  font-weight: 600;
}
.warn {
  color: var(--warn);
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 0.75rem 1.25rem;
  margin-bottom: 1rem;
  font-size: 0.875rem;
}
.fields label:not(.check) {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.25rem;
}
.num {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.num input {
  width: 6rem;
}
</style>
