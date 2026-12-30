<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { formatParamValue } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';
import { errorText } from '../../i18n/errors.ts';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
const v = computed(() => link.vehicle);
// Current ArduPilot gates the whole group behind ARSPD_ENABLE: until it is 1 (and the board
// rebooted) ARSPD_TYPE and the rest don't exist. Seen on a real ArduCopter 4.7.1.
const gate = computed(() => ps.params.get('ARSPD_ENABLE'));
const gated = computed(() => !!gate.value && !gate.value.value);
const enabled = computed(() => !gated.value && !!ps.params.get('ARSPD_TYPE')?.value);
const live = computed(() => (enabled.value ? v.value?.pressure : undefined));
const names = (p: string) => ['TYPE', 'USE', 'PIN', 'BUS', 'PSI_RANGE', 'RATIO', 'OFFSET', 'TUBE_ORDR', 'AUTOCAL', 'SKIP_CAL'].map((s) => `${p}_${s}`);
const result = ref<{ ok: boolean; text: string }>();
const busy = ref(false);
async function calibrate() {
  busy.value = true;
  result.value = undefined;
  try {
    const r = await link.call('baroAirspeedCal');
    if (r !== MAV_RESULT.MAV_RESULT_ACCEPTED) {
      result.value = { ok: false, text: t('flight.refused', { what: t('setup.sensor.calButton'), result: (MAV_RESULT[r] ?? r).toString().replace('MAV_RESULT_', '') }) };
      return;
    }
    await link.call('readParams', ['ARSPD_OFFSET', 'ARSPD2_OFFSET']);
    await new Promise((r2) => setTimeout(r2, 800)); // the read-back arrives as a parameter update
    const p = ps.params.get('ARSPD_OFFSET');
    result.value = { ok: true, text: t('setup.sensor.calDone', { v: p ? formatParamValue(p.type, p.value) : '?' }) };
  } catch (e) {
    result.value = { ok: false, text: errorText(e) };
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.airspeed') }}</h2>
    <div class="live" :class="{ off: !live }">
      <h3>{{ $t('setup.sensor.live') }}</h3>
      <dl v-if="live">
        <dt>{{ $t('setup.sensor.airspeed') }}</dt><dd class="big">{{ v!.hud.airspeed.toFixed(1) }} m/s</dd>
        <dt>{{ $t('setup.sensor.diffPressure') }}</dt><dd>{{ live.diffPa.toFixed(1) }} Pa</dd>
        <dt>{{ $t('setup.sensor.temperature') }}</dt><dd>{{ live.tempC.toFixed(1) }} °C</dd>
      </dl>
      <p v-else class="muted">{{ enabled ? $t('setup.sensor.noData') : gated ? $t('setup.sensor.arspdGate') : $t('setup.sensor.enableHint') }}</p>
    </div>
    <ParamList :names="['ARSPD_ENABLE', ...names('ARSPD'), ...names('ARSPD2')]" />
  </section>
  <section v-if="enabled" class="card">
    <h2>{{ $t('setup.sensor.calTitle') }}</h2>
    <p class="muted">{{ $t('setup.sensor.calIntro') }}</p>
    <button :disabled="busy || !v || v.armed" @click="calibrate">{{ $t('setup.sensor.calButton') }}</button>
    <p v-if="result" :class="result.ok ? 'ok' : 'err'">{{ result.text }}</p>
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
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.3rem 1rem;
  margin: 0;
  align-items: baseline;
}
dt {
  color: var(--muted);
  font-size: 0.85rem;
}
dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.big {
  font-size: 1.6rem;
  font-weight: 700;
}
.ok {
  color: var(--ok);
}
.err {
  color: var(--error);
}
</style>
