<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ParamMeta } from '@gcs/param-meta';
import { formatParamValue, isIntegerType, storedValue, type Param } from '@gcs/vehicle';

const props = defineProps<{ param: Param; meta?: ParamMeta; pending?: number; warn?: boolean }>();
const emit = defineEmits<{
  /** New value to stage, or undefined to drop the pending edit. */
  update: [value: number | undefined];
  editBits: [];
}>();

const { t } = useI18n();
const shown = computed(() => props.pending ?? props.param.value);
const text = computed(() => formatParamValue(props.param.type, shown.value));
const invalid = ref(false);
/**
 * Text being typed, kept apart from the displayed value: the parent re-renders whenever
 * parameters or telemetry change, and Vue re-applies an input's `value` on every render,
 * which would otherwise wipe what the user is typing.
 */
const draft = ref<string | null>(null);
/**
 * A strict choice only for integer parameters with a value list and no range. Elsewhere the
 * documented values are suggestions (e.g. ATC_ACCEL_P_MAX: 0/9000/18000/... but any value in
 * range is valid), so the field stays editable with the values offered as a datalist.
 */
const isEnum = computed(
  () => !!props.meta?.values && !props.meta.bitmask && !props.meta.range && isIntegerType(props.param.type),
);
const suggestions = computed(() => (!isEnum.value && !props.meta?.bitmask ? props.meta?.values : undefined));
const listId = computed(() => (suggestions.value ? `pv-${props.param.name}` : undefined));
const enumHasValue = computed(() => props.meta?.values?.some(([v]) => v === shown.value));

function stage(v: number) {
  const same = storedValue(props.param.type, v) === storedValue(props.param.type, props.param.value);
  emit('update', same ? undefined : v);
}

function onText(ev: Event) {
  const el = ev.target as HTMLInputElement;
  const raw = el.value.trim();
  const v = Number(raw);
  if (raw === '' || !Number.isFinite(v) || (isIntegerType(props.param.type) && !Number.isInteger(v))) {
    invalid.value = true;
    el.title = raw !== '' && Number.isFinite(v) ? t('params.notInteger') : t('params.invalid');
    return;
  }
  invalid.value = false;
  el.title = '';
  draft.value = null;
  stage(v);
}

function cancelEdit(ev: Event) {
  draft.value = null;
  invalid.value = false;
  (ev.target as HTMLInputElement).title = '';
}
</script>

<template>
  <span v-if="meta?.readOnly" class="readonly">{{ text }}</span>
  <select v-else-if="isEnum" :value="shown" :class="{ warn }" @change="stage(Number(($event.target as HTMLSelectElement).value))">
    <option v-if="!enumHasValue" :value="shown">{{ $t('params.unlisted', { v: text }) }}</option>
    <option v-for="[v, label] in meta!.values" :key="v" :value="v">{{ v }}: {{ label }}</option>
  </select>
  <span v-else class="with-button">
    <input
      :value="draft ?? text"
      :list="listId"
      :class="{ invalid, warn: warn && !invalid }"
      inputmode="decimal"
      spellcheck="false"
      @input="draft = ($event.target as HTMLInputElement).value"
      @change="onText"
      @keydown.enter="($event.target as HTMLInputElement).blur()"
      @keydown.esc="cancelEdit"
    />
    <datalist v-if="suggestions" :id="listId">
      <option v-for="[v, label] in suggestions" :key="v" :value="v">{{ label }}</option>
    </datalist>
    <button v-if="meta?.bitmask" class="bits" :title="$t('params.edit')" @click="emit('editBits')">⋯</button>
  </span>
</template>

<style scoped>
select,
input {
  width: 100%;
  padding: 0.15rem 0.4rem;
  font-family: var(--mono);
  font-size: 0.8rem;
}
.with-button {
  display: flex;
  gap: 0.25rem;
}
.bits {
  padding: 0 0.5rem;
  flex: none;
}
.invalid {
  border-color: var(--error);
  outline-color: var(--error);
}
.warn {
  border-color: var(--warn);
}
.readonly {
  font-family: var(--mono);
  font-size: 0.8rem;
  color: var(--muted);
  padding-left: 0.45rem;
}
</style>
