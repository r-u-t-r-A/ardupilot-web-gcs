<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { actionSupported, actionValueOk, DEFAULT_ACTIONS, VEHICLE_ACTIONS, type VehicleAction } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useSettingsStore } from '../../stores/settings.ts';
import { errorText } from '../../i18n/errors.ts';

const { t, te } = useI18n();
const link = useLinkStore();
const settings = useSettingsStore();
const v = computed(() => link.vehicle);

const supported = (a: VehicleAction) => !v.value || actionSupported(a, v.value.firmware);
const shown = computed(() => VEHICLE_ACTIONS.filter((a) => settings.visibleActions.includes(a.id) && supported(a)));
const groups = [...new Set(VEHICLE_ACTIONS.map((a) => a.group))].map((id) => ({ id, actions: VEHICLE_ACTIONS.filter((a) => a.group === id) }));

const values = reactive<Record<string, number | string>>(
  Object.fromEntries(VEHICLE_ACTIONS.filter((a) => a.input).map((a) => [a.id, a.input!.kind === 'number' ? a.input!.default : ''])),
);
const name = (a: VehicleAction) => t(`flight.action.${a.id}`);

// Busy per action: one that waits for an answer must never block another (RTL, say)
const busy = reactive(new Set<string>());
const result = ref<{ ok: boolean; text: string }>();

/** Why the action can't be used right now, if so. */
function blocked(a: VehicleAction): string | undefined {
  if (!v.value || link.connection !== 'connected') return t('flight.actionNoVehicle');
  if (a.when === 'armed' && !v.value.armed) return t('flight.actionArmedOnly');
  if (a.when === 'disarmed' && v.value.armed) return t('flight.actionDisarmedOnly');
  return undefined;
}

async function run(a: VehicleAction) {
  const what = name(a);
  busy.add(a.id);
  result.value = undefined;
  try {
    const r = await link.call('runAction', a.id, a.input ? values[a.id] : undefined);
    if (r === null) result.value = { ok: true, text: t('flight.actionSent', { what }) };
    else if (r === MAV_RESULT.MAV_RESULT_ACCEPTED) result.value = { ok: true, text: t('flight.done', { what }) };
    else result.value = { ok: false, text: t('flight.refused', { what, result: (MAV_RESULT[r] ?? String(r)).replace('MAV_RESULT_', '') }) };
  } catch (e) {
    result.value = { ok: false, text: `${what}: ${errorText(e)}` };
  } finally {
    busy.delete(a.id);
  }
}

const confirmDialog = ref<HTMLDialogElement>();
const pending = ref<VehicleAction>();
function start(a: VehicleAction) {
  if (blocked(a) || busy.has(a.id) || !actionValueOk(a, values[a.id])) return;
  if (!a.confirm) return void run(a);
  pending.value = a;
  confirmDialog.value?.showModal();
}
function confirmed() {
  confirmDialog.value?.close();
  if (pending.value) void run(pending.value);
}

const chooser = ref<HTMLDialogElement>();
function toggle(id: string, on: boolean) {
  settings.visibleActions = on ? [...settings.visibleActions, id] : settings.visibleActions.filter((x) => x !== id);
}
</script>

<template>
  <section class="card actions-panel">
    <div class="head">
      <h2>{{ $t('flight.actions') }}</h2>
      <button class="choose" @click="chooser?.showModal()">{{ $t('flight.actionChoose') }}</button>
    </div>
    <p v-if="result" class="result" :class="result.ok ? 'ok' : 'bad'" role="status">{{ result.text }}</p>
    <p v-if="!shown.length" class="muted">{{ $t('flight.actionNone') }}</p>
    <div class="grid">
      <form v-for="a in shown" :key="a.id" class="action" :data-action="a.id" @submit.prevent="start(a)">
        <button type="submit" :class="{ danger: a.danger }" :title="blocked(a)" :disabled="!!blocked(a) || busy.has(a.id) || !actionValueOk(a, values[a.id])">
          {{ name(a) }}
        </button>
        <template v-if="a.input?.kind === 'number'">
          <input v-model.number="values[a.id]" type="number" :min="a.input.min" :max="a.input.max" :step="a.input.step" :aria-label="$t('flight.actionValue', { what: name(a) })" />
          <span v-if="a.input.unit" class="unit muted">{{ a.input.unit }}</span>
        </template>
        <input v-else-if="a.input" v-model="values[a.id]" type="text" :maxlength="a.input.maxLength" :aria-label="$t('flight.actionValue', { what: name(a) })" />
      </form>
    </div>

    <dialog ref="confirmDialog" class="card">
      <template v-if="pending">
        <h2>{{ $t('flight.actionConfirm') }}</h2>
        <p>
          <strong>{{ name(pending) }}</strong>
          <template v-if="pending.input"> — {{ values[pending.id] }} {{ pending.input.kind === 'number' ? pending.input.unit : '' }}</template>
        </p>
        <p v-if="te(`flight.actionHint.${pending.id}`)" :class="{ bad: pending.danger }">{{ $t(`flight.actionHint.${pending.id}`) }}</p>
        <footer>
          <button @click="confirmDialog?.close()">{{ $t('params.cancel') }}</button>
          <button :class="pending.danger ? 'danger' : 'primary'" @click="confirmed">{{ name(pending) }}</button>
        </footer>
      </template>
    </dialog>

    <dialog ref="chooser" class="card chooser">
      <h2>{{ $t('flight.actionChooseTitle') }}</h2>
      <div class="groups">
        <fieldset v-for="g in groups" :key="g.id">
          <legend>{{ $t(`flight.actionGroup.${g.id}`) }}</legend>
          <label v-for="a in g.actions" :key="a.id" class="check">
            <input type="checkbox" :checked="settings.visibleActions.includes(a.id)" @change="toggle(a.id, ($event.target as HTMLInputElement).checked)" />
            {{ name(a) }}
            <span v-if="!supported(a)" class="muted">{{ $t('flight.actionUnsupported') }}</span>
          </label>
        </fieldset>
      </div>
      <footer>
        <button @click="settings.visibleActions = VEHICLE_ACTIONS.map((a) => a.id)">{{ $t('flight.actionAll') }}</button>
        <button class="left" @click="settings.visibleActions = [...DEFAULT_ACTIONS]">{{ $t('flight.actionDefaults') }}</button>
        <button class="primary" @click="chooser?.close()">{{ $t('flight.actionDone') }}</button>
      </footer>
    </dialog>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.6rem;
}
.head h2 {
  margin: 0;
}
.choose {
  margin-left: auto;
  font-size: 0.78rem;
  padding: 0.2rem 0.5rem;
}
.result {
  margin: 0 0 0.6rem;
  font-size: 0.85rem;
}
.ok {
  color: var(--ok);
}
.bad {
  color: var(--error);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
  gap: 0.5rem;
}
.action {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}
.action button {
  flex: 1;
  padding-inline: 0.4rem;
}
.action input {
  width: 3.75rem;
  padding-inline: 0.4rem 0.2rem;
}
.action input[type='text'] {
  flex: 1;
}
.unit {
  font-size: 0.8rem;
}
dialog {
  color: var(--text);
  width: min(30rem, 92vw);
}
dialog.chooser {
  width: min(44rem, 92vw);
  max-height: 85vh;
}
dialog::backdrop {
  background: #0008;
}
.groups {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
  gap: 0.75rem;
}
fieldset {
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  font-size: 0.875rem;
}
legend {
  color: var(--muted);
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
footer .left {
  margin-right: auto;
}
</style>
