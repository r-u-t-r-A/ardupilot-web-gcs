<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { storedValue } from '@gcs/vehicle';
import { useParamsStore } from '../../stores/params.ts';
import ParamValueEditor from '../params/ParamValueEditor.vue';
import BitmaskDialog from '../params/BitmaskDialog.vue';

/** Editor for one parameter that stages into the shared pending changes (written from the pending bar). */
const props = defineProps<{ name: string }>();
const ps = useParamsStore();
const param = computed(() => ps.params.get(props.name));
const meta = computed(() => ps.meta[props.name]);
const pending = computed(() => ps.pending.get(props.name));
const warn = computed(() => {
  const r = meta.value?.range;
  const v = pending.value ?? param.value?.value;
  return !!r && v !== undefined && (v < r.low || v > r.high);
});

function update(v: number | undefined) {
  if (v === undefined) ps.pending.delete(props.name);
  else ps.pending.set(props.name, v);
  ps.writeErrors.delete(props.name);
}

const bits = ref<InstanceType<typeof BitmaskDialog>>();
const showBits = ref(false);
async function editBits() {
  showBits.value = true;
  await nextTick();
  bits.value?.open();
}
function bitsDone(v: number | null) {
  const p = param.value;
  if (v !== null && p) update(storedValue(p.type, v) === storedValue(p.type, p.value) ? undefined : v);
  showBits.value = false;
}
</script>

<template>
  <span v-if="!param" class="missing" :title="$t('setup.missingParam', { name })">—</span>
  <span v-else class="cell" :class="{ pending: pending !== undefined, error: ps.writeErrors.has(name) }" :title="ps.writeErrors.get(name)">
    <ParamValueEditor :param="param" :meta="meta" :pending="pending" :warn="warn" @update="update" @edit-bits="editBits" />
    <BitmaskDialog v-if="showBits && meta" ref="bits" :name="name" :meta="meta" :value="pending ?? param.value" @done="bitsDone" />
  </span>
</template>

<style scoped>
.cell {
  display: block;
  min-width: 0;
}
.cell.pending :deep(input),
.cell.pending :deep(select) {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.cell.error :deep(input),
.cell.error :deep(select) {
  border-color: var(--error);
}
.missing {
  color: var(--muted);
}
</style>
