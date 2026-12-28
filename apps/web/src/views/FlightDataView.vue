<script setup lang="ts">
import { computed, ref } from 'vue';
import { useLinkStore } from '../stores/link.ts';
import { useFlightStore } from '../stores/flight.ts';
import { useParamsStore } from '../stores/params.ts';
import HudCanvas from '../components/flight/HudCanvas.vue';
import FlightMap from '../components/flight/FlightMap.vue';
import FlightControls from '../components/flight/FlightControls.vue';
import QuickValues from '../components/flight/QuickValues.vue';
import RcServoBars from '../components/flight/RcServoBars.vue';
import ActionsPanel from '../components/flight/ActionsPanel.vue';
import AlertBanner from '../components/flight/AlertBanner.vue';
import AlertsPanel from '../components/flight/AlertsPanel.vue';
import { useAlertsStore } from '../stores/alerts.ts';
import MessagesPanel from '../components/MessagesPanel.vue';

const link = useLinkStore();
const flight = useFlightStore();
const alerts = useAlertsStore();
const ps = useParamsStore();
const vehicle = computed(() => link.vehicle);
const tab = ref<'messages' | 'alerts' | 'rc' | 'servo'>('messages');
const tabs = ['messages', 'alerts', 'rc', 'servo'] as const;
</script>

<template>
  <div class="flight">
    <div class="left">
      <HudCanvas :vehicle="vehicle" />
      <FlightControls />
      <QuickValues :vehicle="vehicle" :home-distance="flight.homeDistance" />
      <ActionsPanel />
    </div>
    <div class="right">
      <div class="map-box">
        <FlightMap class="flight-map" :vehicle="vehicle" :track="flight.track" @clear-track="flight.clearTrack()" />
        <AlertBanner class="over-map" />
      </div>
      <section class="card bottom">
        <div class="tabs" role="tablist">
          <button
            v-for="t in tabs"
            :key="t"
            role="tab"
            :aria-selected="tab === t"
            :class="{ active: tab === t }"
            @click="tab = t"
          >
            {{ $t(`flight.tab.${t}`) }}<template v-if="t === 'alerts' && alerts.active.length"> ({{ alerts.active.length }})</template>
          </button>
        </div>
        <MessagesPanel v-if="tab === 'messages'" class="panel" bare />
        <AlertsPanel v-else-if="tab === 'alerts'" class="panel" />
        <RcServoBars v-else class="panel" :kind="tab" :vehicle="vehicle" :params="ps.params" :meta="ps.meta" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.flight {
  display: grid;
  grid-template-columns: minmax(20rem, 28rem) minmax(0, 1fr);
  gap: 1rem;
  flex: 1;
  min-height: 0;
}
.left {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  overflow-y: auto;
  min-height: 0;
}
.right {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-height: 0;
}
.map-box {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.flight-map {
  flex: 1;
}
.over-map {
  position: absolute;
  top: 3.25rem;
  left: 0.5rem;
  right: 3.5rem;
  z-index: 2;
}
.bottom {
  flex: none;
  height: 15rem;
  display: flex;
  flex-direction: column;
  padding: 0.5rem 0.75rem 0.75rem;
}
.tabs {
  display: flex;
  gap: 0.25rem;
  margin-bottom: 0.5rem;
}
.tabs button {
  background: transparent;
  border-color: transparent;
  font-size: 0.8rem;
}
.tabs button.active {
  background: var(--accent-bg);
  color: var(--accent);
}
.panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
@media (max-width: 62rem) {
  .flight {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .flight-map {
    min-height: 22rem;
  }
}
</style>
