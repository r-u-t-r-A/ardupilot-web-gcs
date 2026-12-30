<script setup lang="ts">
import { computed } from 'vue';
import { isWebSerialSupported } from '@gcs/transport';
import ConnectionBar from './components/ConnectionBar.vue';
import { useCalloutsStore } from './stores/callouts.ts';
import { useAlertsStore } from './stores/alerts.ts';
import StatusBar from './components/StatusBar.vue';
import { i18n, LANGUAGES, setLanguage } from './i18n/index.ts';

// These run with every view: they send their settings to the worker and speak
useAlertsStore();
useCalloutsStore();

const language = computed({ get: () => i18n.global.locale.value, set: setLanguage });
const serialOk = isWebSerialSupported();
const iconUrl = `${import.meta.env.BASE_URL}icon.svg`;
const nav = [
  { key: 'overview', to: '/' },
  { key: 'setup', to: '/setup' },
  { key: 'tuning', to: '/tuning' },
  { key: 'parameters', to: '/parameters' },
  { key: 'flightData', to: '/flight' },
  { key: 'alerts', to: '/alerts' },
  { key: 'voice', to: '/voice' },
  { key: 'joystick', to: '/joystick' },
  { key: 'plan', to: '/plan' },
  { key: 'logs', to: '/logs' },
  { key: 'firmware', to: '/firmware' },
  { key: 'dronecan', to: '/dronecan' },
] as const;
</script>

<template>
  <header class="top">
    <div class="brand">
      <img :src="iconUrl" alt="" />
      <span>{{ $t('app.title') }}</span>
    </div>
    <ConnectionBar />
    <select v-model="language" class="language" :aria-label="$t('app.language')" :title="$t('app.language')">
      <option v-for="(name, l) in LANGUAGES" :key="l" :value="l" :lang="l">{{ name }}</option>
    </select>
  </header>
  <div v-if="!serialOk" class="banner">{{ $t('browser.noSerial') }}</div>
  <div class="body">
    <nav>
      <RouterLink
        v-for="n in nav"
        :key="n.key"
        :to="n.to"
        class="nav-item"
        :class="{ 'router-link-exact-active': n.to !== '/' && $route.path.startsWith(n.to) }"
      >
        {{ $t(`nav.${n.key}`) }}
      </RouterLink>
    </nav>
    <main>
      <RouterView />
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
.top .connection-bar {
  margin-left: auto;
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
.nav-item {
  padding: 0.4rem 0.75rem;
  border-radius: 0.375rem;
  color: var(--text);
  text-decoration: none;
  font-size: 0.9rem;
}
.nav-item:hover:not(.disabled) {
  background: var(--accent-bg);
}
.nav-item.router-link-exact-active {
  background: var(--accent-bg);
  color: var(--accent);
}
main {
  flex: 1;
  overflow: auto;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
@media (max-width: 40rem) {
  .body { flex-direction: column; }
  nav { flex-direction: row; width: auto; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--border); }
}
</style>
