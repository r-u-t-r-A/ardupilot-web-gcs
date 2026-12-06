<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../stores/link.ts';
import { versionString } from '../format.ts';

const link = useLinkStore();
const status = computed(() => {
  if (link.connection !== 'connected') return 'disconnected';
  return link.snapshot?.status ?? 'waiting';
});
const statusKey = computed(() => (status.value === 'waiting' ? 'waiting_status' : status.value));
</script>

<template>
  <footer class="status-bar">
    <span class="dot" :class="status" />
    <span>{{ $t(`link.${statusKey}`) }}</span>
    <template v-if="link.snapshot && link.connection === 'connected'">
      <span>{{ $t('link.msgsPerSec', { n: link.snapshot.messagesPerSecond }) }}</span>
      <span :class="{ warn: link.snapshot.crcErrors > 0 }">{{ $t('link.crcErrors', { n: link.snapshot.crcErrors }) }}</span>
      <span v-if="link.vehicle?.version">{{ versionString(link.vehicle.version) }}</span>
    </template>
    <span v-if="link.error" class="error">{{ link.error }}</span>
  </footer>
</template>

<style scoped>
.status-bar {
  display: flex;
  align-items: center;
  gap: 1.25rem;
  padding: 0.35rem 1rem;
  font-size: 0.8rem;
  color: var(--muted);
  border-top: 1px solid var(--border);
  background: var(--panel);
  font-variant-numeric: tabular-nums;
}
.dot {
  width: 0.6rem;
  height: 0.6rem;
  border-radius: 50%;
  background: var(--muted);
  margin-right: -0.75rem;
}
.dot.connected { background: var(--ok); }
.dot.waiting { background: var(--warn); }
.dot.lost { background: var(--error); }
.warn { color: var(--warn); }
.error { color: var(--error); }
</style>
