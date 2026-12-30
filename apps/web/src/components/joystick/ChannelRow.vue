<script setup lang="ts">
import { computed } from 'vue';
import { JOY_LIMITS as L, newAxis, newSwitch, type ChannelSource } from '@gcs/vehicle';
import EditInput from '../EditInput.vue';

const props = defineProps<{
  ch: number;
  role: string;
  source: ChannelSource | null;
  us: number;
  /** What the vehicle reports for this channel, 0 = nothing. */
  vehicle: number;
  axes: number;
  buttons: number;
  throttle: boolean;
  detecting: boolean;
  off: boolean;
}>();
const emit = defineEmits<{ change: [s: ChannelSource | null]; detect: [] }>();

const KINDS = ['none', 'axis', 'switch2', 'switch3', 'momentary', 'step2', 'step3'] as const;
type Kind = (typeof KINDS)[number];
const kind = computed<Kind>(() => {
  const s = props.source;
  if (!s) return 'none';
  if (s.type === 'axis') return 'axis';
  if (s.type === 'switch') return s.buttons.length === 2 ? 'switch3' : 'switch2';
  return s.mode === 'momentary' ? 'momentary' : s.values.length === 3 ? 'step3' : 'step2';
});
const buttonsUsed = computed(() => (props.source?.type === 'switch' ? props.source.buttons : props.source?.type === 'button' ? [props.source.button] : []));

function setKind(k: Kind) {
  const b = buttonsUsed.value[0] ?? 0;
  const make: Record<Kind, () => ChannelSource | null> = {
    none: () => null,
    axis: () => newAxis(0),
    switch2: () => newSwitch(b),
    switch3: () => newSwitch(b, buttonsUsed.value[1] ?? b + 1),
    momentary: () => ({ type: 'button', button: b, mode: 'momentary', values: [1000, 2000] }),
    step2: () => ({ type: 'button', button: b, mode: 'step', values: [1000, 2000] }),
    step3: () => ({ type: 'button', button: b, mode: 'step', values: [1000, 1500, 2000] }),
  };
  emit('change', make[k]());
}
const target = (ev: Event) => ev.target as HTMLInputElement;
const patch = (p: object) => emit('change', { ...props.source, ...p } as ChannelSource);
function setButton(i: number, b: number) {
  if (props.source?.type === 'switch') patch({ buttons: props.source.buttons.map((x, j) => (j === i ? b : x)) });
  else patch({ button: b });
}
function setValue(i: number, ev: Event) {
  const s = props.source;
  const v = target(ev).valueAsNumber;
  if (s && s.type !== 'axis' && Number.isFinite(v)) patch({ values: s.values.map((x, j) => (j === i ? v : x)) });
}
function setPercent(key: 'deadband' | 'expo', ev: Event) {
  const v = target(ev).valueAsNumber;
  if (Number.isFinite(v)) patch({ [key]: v });
}
/** What puts a switch or button in its position i. */
const posKey = (i: number) => (kind.value.startsWith('step') ? 'step' : i === 0 ? 'off' : 'on');
const pct = (us: number) => `${Math.min(100, Math.max(0, (us - 800) / 14))}%`;
</script>

<template>
  <div class="ch" :data-channel="ch" :class="{ unused: !source }">
    <div class="name"><b>{{ ch }}</b> <span :title="role">{{ role }}</span></div>
    <div class="source">
      <select :value="kind" :aria-label="$t('joystick.sourceOf', { n: ch })" @change="setKind(target($event).value as Kind)">
        <option v-for="k in KINDS" :key="k" :value="k">{{ $t(`joystick.kind.${k}`) }}</option>
      </select>
      <template v-if="source?.type === 'axis'">
        <select :value="source.axis" :aria-label="$t('joystick.axisOf', { n: ch })" @change="patch({ axis: Number(target($event).value) })">
          <option v-for="a in Math.max(axes, source.axis + 1)" :key="a" :value="a - 1">{{ $t('joystick.axis', { n: a }) }}</option>
        </select>
        <label class="check"><input type="checkbox" :checked="source.invert" @change="patch({ invert: target($event).checked })" /> {{ $t('joystick.invert') }}</label>
        <template v-if="!throttle">
          <label>{{ $t('joystick.deadband') }} <EditInput type="number" v-bind="L.deadband" :value="source.deadband" @change="setPercent('deadband', $event)" /></label>
          <label>{{ $t('joystick.expo') }} <EditInput type="number" v-bind="L.expo" :value="source.expo" @change="setPercent('expo', $event)" /></label>
        </template>
      </template>
      <template v-else-if="source">
        <select v-for="(b, i) in buttonsUsed" :key="i" :value="b" :aria-label="$t('joystick.buttonOf', { n: ch })" @change="setButton(i, Number(target($event).value))">
          <option v-for="n in Math.max(buttons, b + 1)" :key="n" :value="n - 1">{{ $t('joystick.button', { n }) }}</option>
        </select>
        <label v-for="(v, i) in source.values" :key="`v${i}`">
          {{ $t(`joystick.pos.${posKey(i)}`, { n: posKey(i) === 'step' ? i + 1 : (buttonsUsed[i - 1] ?? 0) + 1 }) }}
          <EditInput type="number" v-bind="L.value" :value="v" @change="setValue(i, $event)" />
        </label>
      </template>
      <button @click="emit('detect')">{{ detecting ? $t('joystick.detecting') : $t('joystick.detect') }}</button>
    </div>
    <div class="out">
      <span class="track"><span v-if="us" class="fill" :style="{ width: pct(us) }" /><span v-if="vehicle" class="mark" :style="{ left: pct(vehicle) }" /></span>
      <span class="us" data-out>{{ us || '—' }}</span>
      <span class="us" :class="{ warn: off }" data-vehicle>{{ vehicle || '—' }}</span>
    </div>
  </div>
</template>

<style scoped>
.ch {
  display: grid;
  grid-template-columns: 8rem 1fr 18rem;
  gap: 0.75rem;
  align-items: center;
  padding: 0.35rem 0;
  border-top: 1px solid var(--border);
  font-size: 0.85rem;
}
@media (max-width: 60rem) {
  .ch { grid-template-columns: 1fr; }
}
.unused .name,
.unused .out {
  opacity: 0.55;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 0.75rem;
}
.source input[type='number'] {
  width: 4.75rem;
}
.out {
  display: grid;
  grid-template-columns: 1fr 3rem 3rem;
  gap: 0.5rem;
  align-items: center;
}
.track {
  position: relative;
  height: 0.7rem;
  background: var(--border);
  border-radius: 0.2rem;
  overflow: hidden;
}
.fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--accent);
}
.mark {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0.15rem;
  background: var(--text);
}
.us {
  font-family: var(--mono);
  text-align: right;
}
.warn {
  color: var(--warn);
}
</style>
