<script setup lang="ts">
import { computed } from 'vue';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from '../../components/setup/ParamCell.vue';

const link = useLinkStore();
const ps = useParamsStore();
const outputs = computed(() => [...Array(32).keys()].map((i) => i + 1).filter((n) => ps.params.has(`SERVO${n}_FUNCTION`)));
const pwm = (n: number) => link.vehicle?.servo[n - 1] ?? 0;
const pct = (us: number) => Math.min(100, Math.max(0, ((us - 800) / 1400) * 100));
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.servo') }}</h2>
    <p class="muted">{{ $t('setup.servo.intro') }}</p>
    <div class="row head">
      <span>#</span><span>{{ $t('setup.servo.output') }}</span><span>{{ $t('setup.servo.function') }}</span>
      <span>{{ $t('setup.servo.min') }}</span><span>{{ $t('setup.servo.trim') }}</span><span>{{ $t('setup.servo.max') }}</span>
      <span>{{ $t('setup.servo.reversed') }}</span>
    </div>
    <div v-for="n in outputs" :key="n" class="row">
      <span class="n">{{ n }}</span>
      <span class="bar" :title="`${pwm(n)} µs`"><span :style="{ width: `${pct(pwm(n))}%` }" /><em>{{ pwm(n) || '—' }}</em></span>
      <ParamCell :name="`SERVO${n}_FUNCTION`" />
      <ParamCell :name="`SERVO${n}_MIN`" />
      <ParamCell :name="`SERVO${n}_TRIM`" />
      <ParamCell :name="`SERVO${n}_MAX`" />
      <ParamCell :name="`SERVO${n}_REVERSED`" />
    </div>
  </section>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 2rem 8rem minmax(10rem, 1fr) 5.5rem 5.5rem 5.5rem 8rem;
  gap: 0.6rem;
  align-items: center;
  padding: 0.35rem 0;
  border-bottom: 1px solid var(--border);
  font-size: 0.85rem;
}
.head {
  color: var(--muted);
  font-size: 0.72rem;
  text-transform: uppercase;
}
.n {
  font-family: var(--mono);
  color: var(--muted);
}
.bar {
  position: relative;
  height: 1.3rem;
  background: var(--border);
  border-radius: 0.25rem;
  overflow: hidden;
}
.bar > span {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--accent);
  opacity: 0.6;
}
.bar em {
  position: relative;
  font-style: normal;
  font-family: var(--mono);
  font-size: 0.75rem;
  padding-left: 0.35rem;
  line-height: 1.3rem;
}
</style>
