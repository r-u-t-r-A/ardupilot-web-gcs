<script setup lang="ts">
import type { Alert } from '@gcs/vehicle';
import { useAlertsStore } from '../../stores/alerts.ts';

const alerts = useAlertsStore();
const time = (t: number) => new Date(t).toLocaleTimeString();
const state = (a: Alert) => (a.end ? `end.${a.end}` : a.acked ? 'acked' : 'active');
</script>

<template>
  <div class="alerts-panel">
    <p v-if="!alerts.active.length" class="muted">
      {{ $t('alerts.none') }} <RouterLink to="/alerts">{{ $t('alerts.configure') }}</RouterLink>
    </p>
    <div v-for="a in [...alerts.active, ...alerts.recent]" :key="`${a.id}-${a.cleared}`" class="row" :class="{ [a.level]: !a.end, ended: a.end }">
      <time>{{ time(a.raised) }}</time>
      <span class="text"><strong>{{ $t(`alerts.title.${a.code}`) }}</strong> {{ alerts.text(a) }}<template v-if="a.reduced"> {{ $t('alerts.estimated') }}</template></span>
      <span class="state">{{ $t(`alerts.state.${state(a)}`) }}<template v-if="a.cleared"> {{ time(a.cleared) }}</template></span>
      <button v-if="!a.end && !a.acked" @click="alerts.ack(a.id)">{{ $t('alerts.ack') }}</button>
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
  padding: 0.3rem 0;
  font-size: 0.85rem;
}
.text {
  flex: 1;
}
time,
.state,
.ended {
  color: var(--muted);
}
.row.warning strong {
  color: var(--warn);
}
.row.critical strong {
  color: var(--error);
}
button {
  font-size: 0.78rem;
  padding: 0.2rem 0.5rem;
}
a {
  color: var(--accent);
}
</style>
