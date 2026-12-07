<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { useTuningPrefix } from '../components/tuning/prefix.ts';
import PendingBar from '../components/setup/PendingBar.vue';

const link = useLinkStore();
const ps = useParamsStore();
const { supported } = useTuningPrefix();
const ready = computed(() => link.connection === 'connected' && !!link.vehicle && ps.state === 'ready');
const tabs = ['initial', 'basic', 'extended'] as const;
</script>

<template>
  <div v-if="!ready" class="card empty">{{ $t('setup.needParams') }}</div>
  <div v-else-if="!supported" class="card empty">{{ $t('tune.unsupported') }}</div>
  <div v-else class="tuning">
    <nav class="tabs">
      <RouterLink v-for="t in tabs" :key="t" :to="`/tuning/${t}`" class="tab">{{ $t(`tune.tab.${t}`) }}</RouterLink>
    </nav>
    <RouterView />
    <div class="footer"><PendingBar /></div>
  </div>
</template>

<style scoped>
.empty {
  max-width: 40rem;
  margin: 3rem auto;
}
.tuning {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-width: 72rem;
}
.tabs {
  display: flex;
  gap: 0.25rem;
}
.tab {
  padding: 0.4rem 0.8rem;
  border-radius: 0.375rem;
  color: var(--text);
  text-decoration: none;
  font-size: 0.9rem;
}
.tab.router-link-active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.footer {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: var(--bg);
}
</style>
