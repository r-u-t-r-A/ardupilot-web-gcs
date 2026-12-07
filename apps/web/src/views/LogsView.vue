<script setup lang="ts">
import { ref } from 'vue';
import { useLogsStore } from '../stores/logs.ts';
import VehicleLogs from '../components/logs/VehicleLogs.vue';
import LogReview from '../components/logs/LogReview.vue';

/** Mission Planner's "DataFlash Logs": download from the vehicle, and review .bin logs. */
const ls = useLogsStore();
const tab = ref<'vehicle' | 'review'>(ls.opened ? 'review' : 'vehicle');
async function review(name: string, bytes: Uint8Array) {
  tab.value = 'review';
  await ls.openLog(name, bytes);
}
</script>

<template>
  <div class="logs">
    <div class="tabs" role="tablist">
      <button role="tab" :aria-selected="tab === 'vehicle'" :class="{ active: tab === 'vehicle' }" @click="tab = 'vehicle'">{{ $t('logs.tab.vehicle') }}</button>
      <button role="tab" :aria-selected="tab === 'review'" :class="{ active: tab === 'review' }" @click="tab = 'review'">{{ $t('logs.tab.review') }}</button>
    </div>
    <VehicleLogs v-show="tab === 'vehicle'" @review="review" />
    <div v-show="tab === 'review'"><LogReview /></div>
  </div>
</template>

<style scoped>
.logs {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.tabs {
  display: flex;
  gap: 0.25rem;
}
.tabs button {
  background: transparent;
  border-color: transparent;
}
.tabs button.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
</style>
