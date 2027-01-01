<script setup lang="ts">
import { computed } from 'vue';
import { useJoystickStore } from '../../stores/joystick.ts';

/** Calibrates the selected device: where its sticks rest and how far they go. */
const joy = useJoystickStore();
const c = computed(() => joy.calibration);
const calibrated = computed(() => joy.mapping.calibration.some(Boolean));
const list = (axes: number[]) => axes.map((i) => i + 1).join(', ');
const pct = (v: number) => 50 + 49 * Math.max(-1, Math.min(1, v));
</script>

<template>
  <div class="calibration" role="group" :aria-label="$t('joystick.cal.title')">
    <template v-if="!c">
      <span :class="calibrated ? 'ok' : 'muted'">{{ $t(calibrated ? 'joystick.cal.on' : 'joystick.cal.off') }}</span>
      <div class="row">
        <button :disabled="joy.active" @click="joy.calibrate()">{{ $t('joystick.cal.start') }}</button>
        <button :disabled="joy.active" @click="joy.calibrate(true)">{{ $t('joystick.cal.centre') }}</button>
        <button v-if="calibrated" :disabled="joy.active" @click="joy.resetCalibration()">{{ $t('joystick.cal.reset') }}</button>
      </div>
    </template>
    <template v-else>
      <strong>{{ $t('joystick.cal.title') }}</strong>
      <div aria-live="polite">
        <template v-if="c.result">
          <p class="ok">{{ $t('joystick.cal.done') }}</p>
          <p v-if="c.result.unmoved.length" class="warn">{{ $t('joystick.cal.unmoved', { n: list(c.result.unmoved) }) }}</p>
          <p v-if="c.result.free.length" :class="{ warn: c.centreOnly }">{{ $t(c.centreOnly ? 'joystick.cal.notCentred' : 'joystick.cal.free', { n: list(c.result.free) }) }}</p>
        </template>
        <p v-else-if="c.measuring" :class="{ warn: c.disturbed }">{{ $t(c.disturbed ? 'joystick.cal.disturbed' : 'joystick.cal.measuring') }}</p>
        <p v-else-if="c.step !== 'done'">{{ $t(`joystick.cal.${c.step}`) }}</p>
      </div>
      <div v-if="c.step === 'range'" class="axes">
        <div v-for="(a, i) in c.axes" :key="i" class="axis">
          <span>{{ i + 1 }}</span>
          <span class="track">
            <span class="seen" :style="{ left: `${pct(a.min)}%`, width: `${pct(a.max) - pct(a.min)}%` }" />
            <span class="mark" :style="{ left: `${pct(a.now)}%` }" />
          </span>
          <span :class="a.moved ? 'ok' : 'muted'">{{ $t(a.moved ? 'joystick.cal.moved' : 'joystick.cal.notMoved') }}</span>
        </div>
      </div>
      <div class="row">
        <button v-if="c.result" class="primary" @click="joy.cancelCalibration()">{{ $t('joystick.cal.close') }}</button>
        <template v-else>
          <button class="primary" :disabled="c.measuring" @click="joy.calibrateNext()">{{ $t('joystick.cal.next') }}</button>
          <button @click="joy.cancelCalibration()">{{ $t('joystick.cal.cancel') }}</button>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.calibration {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  margin-top: 1rem;
  padding-top: 1rem;
  border-top: 1px solid var(--border);
}
p { margin: 0; }
.row { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.ok { color: var(--ok); }
.warn { color: var(--warn); }
.axes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
  gap: 0.4rem 1rem;
  font-size: 0.8rem;
}
.axis { display: grid; grid-template-columns: 1.5rem 1fr 8rem; gap: 0.5rem; align-items: center; }
.track { position: relative; height: 0.7rem; background: var(--border); border-radius: 0.2rem; }
.seen { position: absolute; top: 0; bottom: 0; background: var(--ok); opacity: 0.5; }
.mark { position: absolute; top: -0.1rem; bottom: -0.1rem; width: 0.25rem; margin-left: -0.125rem; background: var(--accent); }
</style>
