<script setup lang="ts">
import { useAlertsStore } from '../../stores/alerts.ts';

const alerts = useAlertsStore();
</script>

<template>
  <div v-if="alerts.unacknowledged.length" class="alert-banner" role="alert">
    <div v-for="a in alerts.unacknowledged" :key="a.id" class="alert" :class="a.level">
      <div>
        <strong>{{ $t(`alerts.title.${a.code}`) }}</strong>
        <span>{{ alerts.text(a) }}<template v-if="a.reduced"> {{ $t('alerts.estimated') }}</template></span>
      </div>
      <button @click="alerts.ack(a.id)">{{ $t('alerts.ack') }}</button>
    </div>
  </div>
</template>

<style scoped>
.alert-banner {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.5rem 0.75rem;
  border-radius: 0.5rem;
  background: #f2b84b;
  color: #1b1300;
  box-shadow: 0 2px 8px #0006;
}
.alert.critical {
  background: #c62828;
  color: #fff;
}
.alert div {
  display: flex;
  flex-direction: column;
}
.alert span {
  font-size: 0.875rem;
}
.alert button {
  background: #0003;
  border-color: currentColor;
  color: inherit;
  font-weight: 600;
}
</style>
