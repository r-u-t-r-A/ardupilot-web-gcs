<script setup lang="ts">
import { computed } from 'vue';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from '../../components/setup/ParamCell.vue';

const ps = useParamsStore();
const ports = computed(() => [...Array(10).keys()].filter((n) => ps.params.has(`SERIAL${n}_PROTOCOL`)));
const portName = (n: number) => {
  // The docs title each port ("Telem1 protocol selection", "GPS protocol selection"...).
  const title = ps.meta[`SERIAL${n}_PROTOCOL`]?.displayName ?? '';
  const m = title.match(/^(.*?) protocol selection/i);
  return m ? m[1] : '';
};
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.serial') }}</h2>
    <p class="muted">{{ $t('setup.serial.intro') }}</p>
    <div class="table">
      <div class="row head">
        <span>{{ $t('setup.serial.port') }}</span>
        <span>{{ $t('setup.serial.protocol') }}</span>
        <span>{{ $t('setup.serial.baud') }}</span>
        <span>{{ $t('setup.serial.options') }}</span>
      </div>
      <div v-for="n in ports" :key="n" class="row">
        <span><strong>SERIAL{{ n }}</strong> <span class="muted">{{ portName(n) }}</span></span>
        <ParamCell :name="`SERIAL${n}_PROTOCOL`" />
        <ParamCell :name="`SERIAL${n}_BAUD`" />
        <ParamCell :name="`SERIAL${n}_OPTIONS`" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 12rem minmax(10rem, 1fr) 10rem 9rem;
  gap: 0.75rem;
  align-items: center;
  padding: 0.45rem 0;
  border-bottom: 1px solid var(--border);
  font-size: 0.875rem;
}
.head {
  color: var(--muted);
  font-size: 0.72rem;
  text-transform: uppercase;
}
</style>
