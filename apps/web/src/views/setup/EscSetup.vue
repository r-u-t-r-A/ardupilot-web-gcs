<script setup lang="ts">
import { computed, ref } from 'vue';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';
import { errorText } from '../../i18n/errors.ts';

const link = useLinkStore();
const ps = useParamsStore();
const pwmType = computed(() => ps.params.get('MOT_PWM_TYPE')?.value ?? 0);
// MOT_PWM_TYPE: 4-7 = DShot150..1200: digital protocol, no end-point calibration needed
const dshot = computed(() => pwmType.value >= 4 && pwmType.value <= 7);
const dialog = ref<HTMLDialogElement>();
const propsOff = ref(false);
const result = ref<{ ok: boolean; text: string }>();

function open() {
  propsOff.value = false;
  dialog.value?.showModal();
}
async function start() {
  dialog.value?.close();
  try {
    // ESC_CALIBRATION = 3: calibrate on the next boot without needing the throttle stick
    await link.call('setParam', 'ESC_CALIBRATION', 3);
    result.value = { ok: true, text: 'armed' };
  } catch (e) {
    result.value = { ok: false, text: errorText(e) };
  }
}
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.esc') }}</h2>
    <ParamList :names="['MOT_PWM_TYPE', 'MOT_PWM_MIN', 'MOT_PWM_MAX', 'MOT_SPIN_ARM', 'MOT_SPIN_MIN', 'MOT_SPIN_MAX']" />
  </section>
  <section class="card">
    <h2>{{ $t('setup.esc.calibrate') }}</h2>
    <p v-if="dshot" class="ok-text">{{ $t('setup.esc.dshot') }}</p>
    <template v-else>
      <p>{{ $t('setup.esc.intro') }}</p>
      <button v-if="!result?.ok" class="danger" :disabled="!ps.params.has('ESC_CALIBRATION') || link.vehicle?.armed" @click="open">
        {{ $t('setup.esc.start') }}
      </button>
      <ol v-if="result?.ok" class="steps">
        <li>{{ $t('setup.esc.step1') }}</li>
        <li>{{ $t('setup.esc.step2') }}</li>
        <li>{{ $t('setup.esc.step3') }}</li>
        <li>{{ $t('setup.esc.step4') }}</li>
      </ol>
      <p v-if="result && !result.ok" class="err">{{ result.text }}</p>
    </template>
    <dialog ref="dialog" class="card">
      <h2>{{ $t('setup.esc.calibrate') }}</h2>
      <p>{{ $t('setup.esc.warning') }}</p>
      <label class="confirm"><input v-model="propsOff" type="checkbox" /> {{ $t('setup.propsOff') }}</label>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="danger" :disabled="!propsOff" @click="start">{{ $t('setup.esc.start') }}</button>
      </footer>
    </dialog>
  </section>
</template>

<style scoped>
.steps {
  margin: 0.5rem 0 0;
  padding-left: 1.3rem;
  line-height: 1.7;
}
.ok-text {
  color: var(--ok);
}
.err {
  color: var(--error);
}
dialog {
  color: var(--text);
  width: min(30rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
.confirm {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-weight: 600;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
</style>
