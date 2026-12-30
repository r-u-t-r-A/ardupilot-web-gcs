<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { modeList } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useFlightStore } from '../../stores/flight.ts';
import { errorText } from '../../i18n/errors.ts';

const { t } = useI18n();
const link = useLinkStore();
const flight = useFlightStore();
const v = computed(() => link.vehicle);
const modes = computed(() => (v.value ? modeList(v.value.firmware) : []));

const busy = ref(false);
const result = ref<{ ok: boolean; text: string }>();
const dialog = ref<HTMLDialogElement>();
const force = ref(false);

const resultName = (r: number) => (MAV_RESULT[r] ?? String(r)).replace('MAV_RESULT_', '');

async function run(what: string, fn: () => Promise<number>): Promise<boolean> {
  busy.value = true;
  result.value = undefined;
  try {
    const r = await fn();
    const ok = r === MAV_RESULT.MAV_RESULT_ACCEPTED;
    result.value = ok ? { ok, text: t('flight.done', { what }) } : { ok, text: t('flight.refused', { what, result: resultName(r) }) };
    return ok;
  } catch (e) {
    result.value = { ok: false, text: `${what}: ${errorText(e)}` };
    return false;
  } finally {
    busy.value = false;
  }
}

function openArm() {
  force.value = false;
  dialog.value?.showModal();
}
async function confirmArm() {
  dialog.value?.close();
  await run(t('flight.arm'), () => link.call('arm', true, force.value));
}
// Disarm is immediate: on the bench it is the "stop" button. ArduPilot itself refuses a
// non-forced disarm while flying, so this cannot drop a flying vehicle.
const disarm = () => run(t('flight.disarm'), () => link.call('arm', false));
async function onModeChange(ev: Event) {
  const el = ev.target as HTMLSelectElement;
  const ok = await run(t('flight.modeChange'), () => link.call('setMode', Number(el.value)));
  // Refused: show the mode the vehicle is actually in (accepted: the heartbeat updates it)
  if (!ok && v.value) el.value = String(v.value.customMode);
}
const checkNow = () => run(t('flight.prearmCheck'), () => link.call('runPrearmChecks'));
</script>

<template>
  <section class="card controls">
    <div class="row">
      <button v-if="!v?.armed" class="arm" :disabled="!v || busy" @click="openArm">{{ $t('flight.arm') }}</button>
      <button v-else class="disarm" :disabled="busy" @click="disarm">{{ $t('flight.disarm') }}</button>
      <label class="mode">
        <span class="sr-only">{{ $t('flight.mode') }}</span>
        <select :value="v?.customMode" :disabled="!v || busy || !modes.length" @change="onModeChange">
          <option v-if="v && !modes.some(([m]) => m === v!.customMode)" :value="v.customMode">{{ v.modeName }}</option>
          <option v-for="[m, name] in modes" :key="m" :value="m">{{ name }}</option>
        </select>
      </label>
    </div>
    <p v-if="result" class="result" :class="result.ok ? 'ok' : 'bad'" role="status">{{ result.text }}</p>

    <div class="prearm">
      <div class="prearm-head">
        <span class="dot" :class="v?.prearmOk === undefined ? 'unknown' : v.prearmOk ? 'good' : 'bad'" />
        <strong>{{ v?.prearmOk === undefined ? $t('flight.prearmUnknown') : v.prearmOk ? $t('flight.prearmOk') : $t('flight.prearmFail') }}</strong>
        <button class="small" :disabled="!v || busy || v.armed" @click="checkNow">{{ $t('flight.prearmCheck') }}</button>
      </div>
      <ul v-if="flight.prearmMessages.length">
        <li v-for="m in flight.prearmMessages" :key="m">{{ m }}</li>
      </ul>
    </div>

    <dialog ref="dialog" class="card">
      <h2>{{ $t('flight.armTitle') }}</h2>
      <p>{{ $t('flight.armWarning') }}</p>
      <ul v-if="flight.prearmMessages.length" class="bad">
        <li v-for="m in flight.prearmMessages" :key="m">{{ m }}</li>
      </ul>
      <label class="force">
        <input v-model="force" type="checkbox" />
        {{ $t('flight.force') }}
      </label>
      <p v-if="force" class="bad small-text">{{ $t('flight.forceWarning') }}</p>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="arm" @click="confirmArm">{{ force ? $t('flight.forceArm') : $t('flight.arm') }}</button>
      </footer>
    </dialog>
  </section>
</template>

<style scoped>
.controls {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.row {
  display: flex;
  gap: 0.5rem;
}
.mode {
  flex: 1;
}
.mode select {
  width: 100%;
  height: 100%;
  font-weight: 600;
}
button.arm,
button.disarm {
  min-width: 7rem;
  font-weight: 700;
  color: #fff;
}
button.arm {
  background: #c62828;
  border-color: #c62828;
}
button.disarm {
  background: #13894b;
  border-color: #13894b;
}
.result {
  margin: 0;
  font-size: 0.85rem;
}
.ok {
  color: var(--ok);
}
.bad {
  color: var(--error);
}
.prearm-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
}
.prearm-head button {
  margin-left: auto;
}
button.small {
  font-size: 0.78rem;
  padding: 0.2rem 0.5rem;
}
.prearm ul {
  margin: 0.4rem 0 0;
  padding-left: 1.3rem;
  font-size: 0.82rem;
  color: var(--error);
}
.dot {
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 50%;
  flex: none;
}
.dot.good { background: var(--ok); }
.dot.bad { background: var(--error); }
.dot.unknown { background: var(--muted); }
dialog {
  color: var(--text);
  width: min(30rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
.force {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin: 0.5rem 0;
}
.small-text {
  font-size: 0.82rem;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
</style>
