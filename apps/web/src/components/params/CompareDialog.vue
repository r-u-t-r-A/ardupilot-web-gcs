<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ParamMetaMap } from '@gcs/param-meta';
import { formatParamValue, type Param, type ParamDiff } from '@gcs/vehicle';

const props = defineProps<{
  fileName: string;
  diffs: ParamDiff[];
  skipped: number;
  errors: string[];
  params: ReadonlyMap<string, Param>;
  meta: ParamMetaMap;
}>();
const emit = defineEmits<{ stage: [values: [string, number][]] }>();

const dialog = ref<HTMLDialogElement>();
const applicable = computed(() => props.diffs.filter((d) => d.current !== undefined));
const selected = ref(new Set<string>());

defineExpose({
  open() {
    selected.value = new Set(applicable.value.map((d) => d.name));
    dialog.value?.showModal();
  },
});

const fmt = (name: string, v?: number) => {
  if (v === undefined) return '—';
  const p = props.params.get(name);
  const s = p ? formatParamValue(p.type, v) : String(v);
  const label = props.meta[name]?.values?.find(([x]) => x === v)?.[1];
  return label ? `${s} (${label})` : s;
};
function toggle(name: string) {
  const s = new Set(selected.value);
  if (!s.delete(name)) s.add(name);
  selected.value = s;
}
function stage() {
  emit('stage', props.diffs.filter((d) => selected.value.has(d.name)).map((d) => [d.name, d.file]));
  dialog.value?.close();
}
</script>

<template>
  <dialog ref="dialog" class="card">
    <h2>{{ $t('params.compareTitle', { file: fileName }) }}</h2>
    <p v-if="skipped" class="muted">{{ $t('params.compareSkipped', { n: skipped }) }}</p>
    <p v-if="errors.length" class="warn" :title="errors.join('\n')">{{ $t('params.compareErrors', { n: errors.length }) }}</p>
    <p v-if="!diffs.length">{{ $t('params.compareNone') }}</p>
    <div v-else class="table">
      <div class="row head">
        <span />
        <span>{{ $t('params.colName') }}</span>
        <span>{{ $t('params.compareCurrent') }}</span>
        <span>{{ $t('params.compareFile') }}</span>
      </div>
      <label v-for="d in diffs" :key="d.name" class="row" :class="{ missing: d.current === undefined }">
        <input type="checkbox" :disabled="d.current === undefined" :checked="selected.has(d.name)" @change="toggle(d.name)" />
        <span class="name" :title="meta[d.name]?.displayName">{{ d.name }}</span>
        <span>{{ d.current === undefined ? $t('params.notOnVehicle') : fmt(d.name, d.current) }}</span>
        <span class="file">{{ fmt(d.name, d.file) }}</span>
      </label>
    </div>
    <footer>
      <template v-if="applicable.length">
        <button @click="selected = new Set(applicable.map((d) => d.name))">{{ $t('params.selectAll') }}</button>
        <button @click="selected = new Set()">{{ $t('params.selectNone') }}</button>
      </template>
      <span class="spacer" />
      <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
      <button class="primary" :disabled="!selected.size" @click="stage">{{ $t('params.stage', selected.size) }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  color: var(--text);
  width: min(52rem, 94vw);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
}
dialog:not([open]) {
  display: none;
}
dialog::backdrop {
  background: #0008;
}
.table {
  overflow: auto;
  min-height: 0;
  flex: 1;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
}
.row {
  display: grid;
  grid-template-columns: 2rem 13rem 1fr 1fr;
  gap: 0.5rem;
  align-items: center;
  padding: 0.25rem 0.5rem;
  font-size: 0.85rem;
  border-bottom: 1px solid var(--border);
}
.head {
  position: sticky;
  top: 0;
  background: var(--card);
  color: var(--muted);
  font-size: 0.75rem;
  text-transform: uppercase;
}
.name {
  font-family: var(--mono);
}
.file {
  color: var(--accent);
}
.missing {
  opacity: 0.55;
}
.warn {
  color: var(--warn);
}
footer {
  display: flex;
  gap: 0.5rem;
  margin-top: 1rem;
}
.spacer {
  flex: 1;
}
</style>
