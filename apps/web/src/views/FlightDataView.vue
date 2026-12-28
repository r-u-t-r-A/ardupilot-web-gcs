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
import MessagesPanel from '../components/MessagesPanel.vue';

const link = useLinkStore();
const flight = useFlightStore();
const ps = useParamsStore();
const vehicle = computed(() => link.vehicle);
const tab = ref<'messages' | 'actions' | 'rc' | 'servo'>('messages');
const tabs = ['messages', 'actions', 'rc', 'servo'] as const;
</script>

<template>
  <div class="flight">
    <div class="left">
      <HudCanvas :vehicle="vehicle" />
      <FlightControls />
      <QuickValues :vehicle="vehicle" :home-distance="flight.homeDistance" />
    </div>
    <div class="right">
      <FlightMap class="flight-map" :vehicle="vehicle" :track="flight.track" @clear-track="flight.clearTrack()" />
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
            {{ $t(`flight.tab.${t}`) }}
          </button>
        </div>
        <MessagesPanel v-if="tab === 'messages'" class="panel" bare />
        <ActionsPanel v-else-if="tab === 'actions'" class="panel" />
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
.flight-map {
  flex: 1;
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
