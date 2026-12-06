<script setup lang="ts">
import { useParamsStore } from '../../stores/params.ts';

/** Shared footer for setup screens: write/discard staged parameter changes, offer a reboot. */
const ps = useParamsStore();
</script>

<template>
  <div v-if="ps.pending.size || ps.writing || ps.writeErrors.size" class="pending-bar">
    <span>
      {{ ps.writing ? $t('params.writing', ps.writing) : $t('setup.pending', ps.pending.size) }}
      <span v-if="ps.writeErrors.size" class="err">· {{ $t('setup.writeFailed', ps.writeErrors.size) }}</span>
    </span>
    <span class="spacer" />
    <button :disabled="!!ps.writing" @click="ps.pending.clear(); ps.writeErrors.clear()">{{ $t('params.discard') }}</button>
    <button class="primary" :disabled="!ps.pending.size || !!ps.writing" @click="ps.writePending()">{{ $t('params.write', ps.pending.size) }}</button>
  </div>
  <div v-if="ps.rebootNeeded" class="reboot">
    {{ $t('params.rebootNeeded') }}
    <button class="primary" @click="ps.reboot()">{{ $t('params.reboot') }}</button>
  </div>
</template>

<style scoped>
.pending-bar,
.reboot {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.6rem 0.9rem;
  border-radius: 0.5rem;
  font-size: 0.875rem;
}
.pending-bar {
  background: var(--accent-bg);
  border: 1px solid var(--accent);
}
.reboot {
  background: var(--warn-bg);
  color: var(--warn);
}
.spacer {
  flex: 1;
}
.err {
  color: var(--error);
}
</style>
