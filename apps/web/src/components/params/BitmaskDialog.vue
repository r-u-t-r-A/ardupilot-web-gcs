<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ParamMeta } from '@gcs/param-meta';

const props = defineProps<{ name: string; meta: ParamMeta; value: number }>();
const emit = defineEmits<{ done: [value: number | null] }>();

const dialog = ref<HTMLDialogElement>();
const v = ref(props.value);
watch(() => props.value, (nv) => (v.value = nv));

const isSet = (bit: number) => Math.floor(v.value / 2 ** bit) % 2 === 1; // bits up to 31 without int32 sign issues
function toggle(bit: number) {
  v.value += isSet(bit) ? -(2 ** bit) : 2 ** bit;
}
defineExpose({ open: () => dialog.value?.showModal() });
function close(result: number | null) {
  dialog.value?.close();
  emit('done', result);
}
</script>

<template>
  <dialog ref="dialog" class="card" @cancel.prevent="close(null)">
    <h2>{{ name }} — {{ meta.displayName }}</h2>
    <div class="bits">
      <label v-for="[bit, label] in meta.bitmask" :key="bit">
        <input type="checkbox" :checked="isSet(bit)" @change="toggle(bit)" />
        <span class="num">{{ bit }}</span> {{ label }}
      </label>
    </div>
    <footer>
      <code>= {{ v }}</code>
      <button @click="close(null)">{{ $t('params.cancel') }}</button>
      <button class="primary" @click="close(v)">{{ $t('params.ok') }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  color: var(--text);
  width: min(36rem, 90vw);
  max-height: 80vh;
}
dialog::backdrop {
  background: #0008;
}
.bits {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
  gap: 0.35rem 1rem;
  overflow: auto;
  max-height: 55vh;
}
label {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-size: 0.875rem;
}
.num {
  color: var(--muted);
  font-family: var(--mono);
  width: 1.5rem;
  text-align: right;
}
footer {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
  align-items: center;
  margin-top: 1rem;
}
footer code {
  margin-right: auto;
}
</style>
