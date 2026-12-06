<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
const v = computed(() => link.vehicle);

/** Motors per FRAME_CLASS (ArduPilot AP_Motors), for the test buttons. */
const MOTORS: Record<number, number> = { 1: 4, 2: 6, 3: 8, 4: 8, 5: 6, 7: 3, 10: 2, 12: 12, 14: 10 };
const frameClass = computed(() => ps.params.get('FRAME_CLASS')?.value ?? ps.params.get('Q_FRAME_CLASS')?.value ?? 0);
const count = computed(() => MOTORS[frameClass.value] ?? 4);
const letters = computed(() => [...Array(count.value).keys()].map((i) => String.fromCharCode(65 + i)));

const propsOff = ref(false);
const throttle = ref(5);
const seconds = ref(2);
const result = ref<{ ok: boolean; text: string }>();

async function test(motor: number, n = 0) {
  result.value = undefined;
  const r = await link.call('motorTest', motor, throttle.value, seconds.value, n).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
  const what = n > 1 ? t('setup.motors.all') : t('setup.motors.motor', { m: letters.value[motor - 1] });
  result.value = r === MAV_RESULT.MAV_RESULT_ACCEPTED ? { ok: true, text: t('flight.done', { what }) } : { ok: false, text: t('flight.refused', { what, result: (MAV_RESULT[r] ?? r).toString().replace('MAV_RESULT_', '') }) };
}
const stop = () => link.call('motorTest', 1, 0, 0, 0);
const disabled = computed(() => !propsOff.value || !v.value || v.value.armed);
const pct = (us: number) => Math.min(100, Math.max(0, ((us - 1000) / 1000) * 100));
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.motors') }}</h2>
    <p class="warn-box">{{ $t('setup.motors.warning') }}</p>
    <label class="confirm"><input v-model="propsOff" type="checkbox" /> {{ $t('setup.propsOff') }}</label>
    <div class="controls">
      <label>{{ $t('setup.motors.throttle') }} <input v-model.number="throttle" type="number" min="1" max="30" step="1" /> %</label>
      <label>{{ $t('setup.motors.duration') }} <input v-model.number="seconds" type="number" min="0.5" max="10" step="0.5" /> s</label>
    </div>
    <p class="muted">{{ $t('setup.motors.order') }}</p>
    <div class="buttons">
      <button v-for="(l, i) in letters" :key="l" :disabled="disabled" @click="test(i + 1)">{{ $t('setup.motors.motor', { m: l }) }}</button>
      <button :disabled="disabled" @click="test(1, count)">{{ $t('setup.motors.all') }}</button>
      <button class="danger" :disabled="!v" @click="stop">{{ $t('setup.motors.stop') }}</button>
    </div>
    <p v-if="v?.armed" class="err">{{ $t('setup.motors.armed') }}</p>
    <p v-if="result" :class="result.ok ? 'ok-text' : 'err'">{{ result.text }}</p>
    <div class="outputs">
      <div v-for="(l, i) in letters" :key="l" class="out">
        <span class="n">{{ i + 1 }}</span>
        <span class="track"><span :style="{ width: `${pct(v?.servo[i] ?? 0)}%` }" /></span>
        <span class="us">{{ v?.servo[i] || '—' }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.warn-box {
  padding: 0.6rem 0.8rem;
  border-radius: 0.375rem;
  background: var(--warn-bg);
  color: var(--warn);
}
.confirm {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-weight: 600;
  margin: 0.75rem 0;
}
.controls {
  display: flex;
  gap: 1.5rem;
  flex-wrap: wrap;
}
.controls label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.875rem;
}
.controls input {
  width: 5rem;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0.5rem 0;
}
.err {
  color: var(--error);
}
.ok-text {
  color: var(--ok);
}
.outputs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 0.35rem 1.5rem;
  margin-top: 0.75rem;
}
.out {
  display: grid;
  grid-template-columns: 1.5rem 1fr 3rem;
  gap: 0.5rem;
  align-items: center;
  font-size: 0.8rem;
}
.n,
.us {
  font-family: var(--mono);
}
.track {
  height: 0.7rem;
  background: var(--border);
  border-radius: 0.2rem;
  overflow: hidden;
}
.track > span {
  display: block;
  height: 100%;
  background: var(--accent);
}
</style>
