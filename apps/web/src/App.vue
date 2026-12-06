<script setup lang="ts">
import { isWebSerialSupported } from '@gcs/transport';
import ConnectionBar from './components/ConnectionBar.vue';
import StatusBar from './components/StatusBar.vue';
import OverviewView from './views/OverviewView.vue';

const serialOk = isWebSerialSupported();
const iconUrl = `${import.meta.env.BASE_URL}icon.svg`;
// Later phases plug in here; shown disabled so the layout is final from day one.
const nav = [
  { key: 'overview', enabled: true },
  { key: 'setup', enabled: false },
  { key: 'parameters', enabled: false },
  { key: 'flightData', enabled: false },
  { key: 'firmware', enabled: false },
] as const;
</script>

<template>
  <header class="top">
    <div class="brand">
      <img :src="iconUrl" alt="" />
      <span>{{ $t('app.title') }}</span>
    </div>
    <ConnectionBar />
  </header>
  <div v-if="!serialOk" class="banner">{{ $t('browser.noSerial') }}</div>
  <div class="body">
    <nav>
      <button
        v-for="n in nav"
        :key="n.key"
        :class="{ active: n.key === 'overview' }"
        :disabled="!n.enabled"
        :title="n.enabled ? undefined : $t('nav.comingSoon')"
      >
        {{ $t(`nav.${n.key}`) }}
      </button>
    </nav>
    <main>
      <OverviewView />
    </main>
  </div>
  <StatusBar />
</template>

<style scoped>
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
  padding: 0.6rem 1rem;
  background: var(--panel);
  border-bottom: 1px solid var(--border);
}
.brand {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-weight: 600;
}
.brand img {
  width: 1.75rem;
  height: 1.75rem;
}
.banner {
  padding: 0.5rem 1rem;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 0.875rem;
}
.body {
  flex: 1;
  display: flex;
  min-height: 0;
}
nav {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.75rem 0.5rem;
  width: 11rem;
  flex: none;
  border-right: 1px solid var(--border);
}
nav button {
  text-align: left;
  background: transparent;
  border-color: transparent;
}
nav button.active {
  background: var(--accent-bg);
  color: var(--accent);
}
main {
  flex: 1;
  overflow: auto;
  padding: 1rem;
}
@media (max-width: 40rem) {
  .body { flex-direction: column; }
  nav { flex-direction: row; width: auto; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--border); }
}
</style>
