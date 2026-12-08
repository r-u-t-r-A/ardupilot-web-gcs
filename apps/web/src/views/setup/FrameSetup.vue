<script setup lang="ts">
import { computed } from 'vue';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';
import MotorDiagram from '../../components/setup/MotorDiagram.vue';
import { MOTOR_DIAGRAMS_URL, useMotorLayout } from '../../components/setup/motors.ts';

const ps = useParamsStore();
const v = (n: string) => ps.params.get(n)?.value;
// Copter: FRAME_CLASS/TYPE. QuadPlane: Q_FRAME_CLASS/TYPE (only present when Q_ENABLE = 1).
const names = computed(() =>
  ps.params.has('FRAME_CLASS') ? ['FRAME_CLASS', 'FRAME_TYPE'] : v('Q_ENABLE') ? ['Q_FRAME_CLASS', 'Q_FRAME_TYPE'] : [],
);
const plane = computed(() => ps.params.has('Q_ENABLE') && !v('Q_ENABLE'));
// Follows staged edits, so picking a class/type previews its layout before writing
const { frameClass, layout, preview, outputs } = useMotorLayout(true);
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.frame') }}</h2>
    <p class="muted">{{ $t('setup.frame.intro') }}</p>
    <div v-if="names.length" class="frame">
      <ParamList :names="names" class="params" />
      <div class="diagram">
        <h3>{{ $t('setup.motorDiagram.title') }}</h3>
        <MotorDiagram v-if="layout" :layout="layout" :outputs="outputs" />
        <p v-else class="muted">{{ frameClass ? $t('setup.motorDiagram.none') : $t('setup.motorDiagram.unset') }}</p>
        <p v-if="preview" class="preview">{{ $t('setup.motorDiagram.preview') }}</p>
        <p class="muted small">{{ $t('setup.motorDiagram.explain') }}</p>
        <a :href="MOTOR_DIAGRAMS_URL" target="_blank" rel="noopener" class="small">{{ $t('setup.motorDiagram.wiki') }}</a>
      </div>
    </div>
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

<style scoped>
.frame {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem 2rem;
  align-items: flex-start;
}
.params {
  flex: 1 1 28rem;
  min-width: 0;
}
.diagram {
  flex: 0 1 20rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.4rem;
  margin: 0 auto;
}
.diagram h3 {
  margin: 0;
  font-size: 0.95rem;
}
.diagram p {
  margin: 0;
  text-align: center;
}
.small {
  font-size: 0.8rem;
}
.preview {
  padding: 0.4rem 0.6rem;
  border-radius: 0.375rem;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 0.8rem;
}
</style>
