<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from '../../components/setup/ParamCell.vue';

const link = useLinkStore();
const ps = useParamsStore();
// Copter/Plane: FLTMODE_CH + FLTMODE1..6. Rover: MODE_CH + MODE1..6.
const prefix = computed(() => (ps.params.has('FLTMODE1') ? 'FLTMODE' : ps.params.has('MODE1') ? 'MODE' : null));
const channel = computed(() => (prefix.value ? ps.params.get(`${prefix.value}_CH`)?.value : undefined));
const pwm = computed(() => (channel.value ? link.vehicle?.rc.channels[channel.value - 1] ?? 0 : 0));

/** ArduPilot RC_Channel::read_6pos_switch thresholds. */
const BOUNDS = [1231, 1361, 1491, 1621, 1750];
const RANGES = ['< 1231', '1231 – 1360', '1361 – 1490', '1491 – 1620', '1621 – 1749', '≥ 1750'];
const activeSlot = computed(() => {
  if (!pwm.value) return undefined;
  const i = BOUNDS.findIndex((b) => pwm.value < b);
  return (i === -1 ? 5 : i) + 1;
});
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.modes') }}</h2>
    <template v-if="prefix">
      <div class="modes-top">
        <label>{{ $t('setup.modes.channel') }} <ParamCell :name="`${prefix}_CH`" class="ch" /></label>
        <span>{{ $t('setup.modes.pwm') }}: <strong>{{ pwm || '—' }}</strong></span>
        <span>{{ $t('setup.modes.current') }}: <strong>{{ link.vehicle?.modeName }}</strong></span>
      </div>
      <div v-for="n in 6" :key="n" class="slot" :class="{ active: activeSlot === n }">
        <span class="num">{{ $t('setup.modes.slot', { n }) }}</span>
        <ParamCell :name="`${prefix}${n}`" />
        <span class="range muted">{{ RANGES[n - 1] }} µs</span>
      </div>
      <p v-if="!pwm" class="muted">{{ $t('setup.modes.noRc') }}</p>
    </template>
    <p v-else>{{ $t('setup.noneOnVehicle') }}</p>
  </section>
</template>

<style scoped>
.modes-top {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 2rem;
  align-items: center;
  margin-bottom: 0.75rem;
  font-size: 0.9rem;
}
.modes-top label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.ch {
  width: 6rem;
}
.slot {
  display: grid;
  grid-template-columns: 6rem minmax(10rem, 18rem) auto;
  gap: 1rem;
  align-items: center;
  padding: 0.45rem 0.6rem;
  border-radius: 0.375rem;
  border: 1px solid transparent;
}
.slot.active {
  background: var(--accent-bg);
  border-color: var(--accent);
}
.slot.active .num {
  color: var(--accent);
  font-weight: 700;
}
.range {
  font-family: var(--mono);
  font-size: 0.8rem;
}
</style>
