<script setup lang="ts">
import { computed } from 'vue';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';

const ps = useParamsStore();
const v = (n: string) => ps.params.get(n)?.value;
// Copter: FRAME_CLASS/TYPE. QuadPlane: Q_FRAME_CLASS/TYPE (only present when Q_ENABLE = 1).
const names = computed(() =>
  ps.params.has('FRAME_CLASS') ? ['FRAME_CLASS', 'FRAME_TYPE'] : v('Q_ENABLE') ? ['Q_FRAME_CLASS', 'Q_FRAME_TYPE'] : [],
);
const plane = computed(() => ps.params.has('Q_ENABLE') && !v('Q_ENABLE'));
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.frame') }}</h2>
    <p class="muted">{{ $t('setup.frame.intro') }}</p>
    <ParamList v-if="names.length" :names="names" />
    <template v-else-if="plane">
      <p>{{ $t('setup.frame.plane') }}</p>
      <ParamList :names="['Q_ENABLE']" />
    </template>
    <p v-else>{{ $t('setup.frame.none') }}</p>
  </section>
  <section class="card">
    <h2>{{ $t('setup.frame.orientation') }}</h2>
    <p class="muted">{{ $t('setup.frame.orientationIntro') }}</p>
    <ParamList :names="['AHRS_ORIENTATION']" />
  </section>
</template>
