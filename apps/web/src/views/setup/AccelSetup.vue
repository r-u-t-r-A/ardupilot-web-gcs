<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { formatParamValue } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useCalStore } from '../../stores/cal.ts';
import { useParamsStore } from '../../stores/params.ts';

const { t } = useI18n();
const link = useLinkStore();
const cal = useCalStore();
const ps = useParamsStore();
const accel = computed(() => cal.state.accel);
const busy = computed(() => ['starting', 'position', 'sampling'].includes(accel.value.phase));
const POSITIONS = ['', 'level', 'left', 'right', 'noseDown', 'noseUp', 'back'];
const OFFSETS = ['INS_ACCOFFS_X', 'INS_ACCOFFS_Y', 'INS_ACCOFFS_Z', 'INS_ACC2OFFS_X', 'INS_ACC2OFFS_Y', 'INS_ACC2OFFS_Z', 'AHRS_TRIM_X', 'AHRS_TRIM_Y'];
const shown = computed(() => OFFSETS.filter((n) => ps.params.has(n)));
const levelResult = ref<{ ok: boolean; text: string }>();

// The autopilot saves new offsets itself; read them back so the screen and setup status update.
watch(() => accel.value.phase, (p) => {
  if (p === 'success') void link.call('readParams', OFFSETS);
});

async function level() {
  levelResult.value = undefined;
  const r = await link.call('levelCal').catch(() => MAV_RESULT.MAV_RESULT_FAILED);
  levelResult.value = r === MAV_RESULT.MAV_RESULT_ACCEPTED
    ? { ok: true, text: t('setup.accel.levelDone') }
    : { ok: false, text: t('flight.refused', { what: t('setup.accel.level'), result: (MAV_RESULT[r] ?? r).toString().replace('MAV_RESULT_', '') }) };
  void link.call('readParams', ['AHRS_TRIM_X', 'AHRS_TRIM_Y']);
}
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.accel.title') }}</h2>
    <p class="muted">{{ $t('setup.accel.intro') }}</p>

    <div v-if="accel.phase === 'position' || accel.phase === 'sampling'" class="prompt" role="status">
      <div class="step">{{ $t('setup.accel.step', { n: accel.position, of: 6 }) }}</div>
      <div class="pose">{{ $t(`setup.accel.pos.${POSITIONS[accel.position ?? 0]}`) }}</div>
      <button class="primary" :disabled="accel.phase === 'sampling'" @click="link.call('confirmAccelPosition')">
        {{ accel.phase === 'sampling' ? $t('setup.accel.sampling') : $t('setup.accel.inPosition') }}
      </button>
    </div>
    <div v-else-if="accel.phase === 'starting'" class="prompt">{{ $t('setup.accel.starting') }}</div>
    <div v-else-if="accel.phase === 'success'" class="result ok">{{ $t('setup.accel.success') }}</div>
    <div v-else-if="accel.phase === 'failed'" class="result bad">{{ $t('setup.accel.failed') }}</div>

    <div class="actions">
      <button v-if="!busy" class="primary" :disabled="!link.vehicle || link.vehicle.armed" @click="link.call('startAccel')">
        {{ accel.phase === 'idle' ? $t('setup.accel.start') : $t('setup.accel.again') }}
      </button>
    </div>
    <ul v-if="accel.messages.length" class="log">
      <li v-for="(m, i) in accel.messages" :key="i">{{ m }}</li>
    </ul>
  </section>

  <section class="card">
    <h2>{{ $t('setup.accel.level') }}</h2>
    <p class="muted">{{ $t('setup.accel.levelIntro') }}</p>
    <button :disabled="!link.vehicle || link.vehicle.armed || busy" @click="level">{{ $t('setup.accel.levelButton') }}</button>
    <p v-if="levelResult" :class="levelResult.ok ? 'ok' : 'bad'">{{ levelResult.text }}</p>
  </section>

  <section class="card">
    <h2>{{ $t('setup.accel.current') }}</h2>
    <dl>
      <template v-for="n in shown" :key="n">
        <dt><code>{{ n }}</code></dt>
        <dd>{{ formatParamValue(ps.params.get(n)!.type, ps.params.get(n)!.value) }}</dd>
      </template>
    </dl>
  </section>
</template>

<style scoped>
.prompt {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
  padding: 1.5rem;
  margin: 0.75rem 0;
  border-radius: 0.5rem;
  background: var(--accent-bg);
  text-align: center;
}
.step {
  color: var(--muted);
  font-size: 0.85rem;
}
.pose {
  font-size: 1.4rem;
  font-weight: 700;
}
.result {
  padding: 0.75rem 1rem;
  border-radius: 0.5rem;
  margin: 0.75rem 0;
  font-weight: 600;
}
.result.ok {
  background: color-mix(in srgb, var(--ok) 14%, transparent);
  color: var(--ok);
}
.result.bad {
  background: color-mix(in srgb, var(--error) 14%, transparent);
  color: var(--error);
}
.ok {
  color: var(--ok);
}
.bad {
  color: var(--error);
}
.log {
  font-family: var(--mono);
  font-size: 0.8rem;
  color: var(--muted);
  margin: 0.75rem 0 0;
  padding-left: 1.2rem;
}
dl {
  display: grid;
  grid-template-columns: auto auto;
  justify-content: start;
  gap: 0.3rem 1.5rem;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
dd {
  margin: 0;
  font-family: var(--mono);
}
</style>
