<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { useFlightStore } from '../stores/flight.ts';
import { useSetupSteps } from './setup/steps.ts';
import PendingBar from '../components/setup/PendingBar.vue';

const link = useLinkStore();
const ps = useParamsStore();
const flight = useFlightStore();
const steps = useSetupSteps();
const ready = computed(() => link.connection === 'connected' && !!link.vehicle && ps.state === 'ready');
const badge: Record<string, string> = { ok: '✓', todo: '!', warn: '!', na: '–' };
</script>

<template>
  <div v-if="!ready" class="card empty">
    {{ link.connection === 'connected' && ps.state === 'loading' ? $t('params.loading') : $t('setup.needParams') }}
  </div>
  <div v-else class="setup">
    <nav class="steps" :aria-label="$t('nav.setup')">
      <RouterLink
        v-for="s in steps"
        :key="s.key"
        :to="`/setup/${s.key}`"
        class="step"
        :class="s.status"
        :title="s.status ? $t(`setup.status.${s.status}`) : undefined"
      >
        <span class="badge" aria-hidden="true">{{ badge[s.status] ?? '' }}</span>
        {{ $t(`setup.step.${s.key}`) }}
      </RouterLink>
    </nav>
    <div class="content">
      <div v-if="flight.prearmMessages.length" class="prearm">
        <strong>{{ $t('flight.prearmFail') }}:</strong>
        <span v-for="m in flight.prearmMessages" :key="m">{{ m }}</span>
      </div>
      <RouterView />
      <div class="footer">
        <PendingBar />
      </div>
    </div>
  </div>
</template>

<style scoped>
.empty {
  max-width: 40rem;
  margin: 3rem auto;
}
.setup {
  display: grid;
  grid-template-columns: 13rem minmax(0, 1fr);
  gap: 1rem;
  flex: 1;
  min-height: 0;
}
.steps {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  overflow-y: auto;
}
.step {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.4rem 0.6rem;
  border-radius: 0.375rem;
  color: var(--text);
  text-decoration: none;
  font-size: 0.875rem;
}
.step:hover {
  background: var(--accent-bg);
}
.step.router-link-active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.step.na {
  opacity: 0.5;
}
.badge {
  width: 1.2rem;
  height: 1.2rem;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 0.72rem;
  font-weight: 700;
  flex: none;
  border: 1px solid var(--border);
  color: var(--muted);
}
.ok .badge {
  background: var(--ok);
  border-color: var(--ok);
  color: #fff;
}
.todo .badge {
  background: var(--error);
  border-color: var(--error);
  color: #fff;
}
.warn .badge {
  background: var(--warn);
  border-color: var(--warn);
  color: #fff;
}
.content {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  overflow-y: auto;
  min-height: 0;
  padding-right: 0.25rem;
}
.prearm {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem 0.8rem;
  font-size: 0.85rem;
  padding: 0.5rem 0.75rem;
  border-radius: 0.375rem;
  background: color-mix(in srgb, var(--error) 12%, transparent);
  color: var(--error);
}
.footer {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: var(--bg);
  padding-top: 0.25rem;
}
.footer:empty {
  display: none;
}
@media (max-width: 50rem) {
  .setup {
    grid-template-columns: 1fr;
  }
  .steps {
    flex-direction: row;
    overflow-x: auto;
  }
}
</style>
