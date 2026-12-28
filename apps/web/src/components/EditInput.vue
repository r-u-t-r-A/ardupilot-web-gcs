<script setup lang="ts">
import { nextTick } from 'vue';

/**
 * A text or number field that keeps what is being typed until it is committed (change event).
 * Use it instead of <input :value> wherever telemetry redraws the screen: Vue writes `value` back
 * on every render of the component that owns the input, which erases half-typed text. Being its
 * own component, this one renders only when its props change.
 */
const props = defineProps<{ value: string | number }>();
const emit = defineEmits<{ change: [ev: Event] }>();

async function onChange(ev: Event) {
  const el = ev.target as HTMLInputElement;
  emit('change', ev);
  // Rejected or adjusted by the owner: show the value that counts
  await nextTick();
  if (el.value !== String(props.value)) el.value = String(props.value);
}
</script>

<template>
  <input :value="value" @change="onChange" />
</template>
