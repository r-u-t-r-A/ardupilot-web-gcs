<script setup lang="ts">
import { computed } from 'vue';
import { modeList, modeName, type ActionTrigger, type Firmware, type JoystickAction } from '@gcs/vehicle';

const props = defineProps<{ n: number; action: JoystickAction; axes: number; buttons: number; firmware: Firmware; detecting: boolean }>();
const emit = defineEmits<{ change: [a: JoystickAction]; remove: []; detect: [] }>();

const val = (ev: Event) => (ev.target as HTMLSelectElement).value;
const when = computed(() => props.action.when);
const kind = computed(() => (when.value.type === 'axis' ? 'axis' : when.value.buttons.length === 2 ? 'switch3' : 'button'));
const setWhen = (w: ActionTrigger) => emit('change', { ...props.action, when: w });
function setKind(k: string) {
  if (k === 'axis') setWhen({ type: 'axis', axis: 0, pos: 2 });
  else setWhen({ type: 'switch', buttons: k === 'switch3' ? [0, 1] : [0], pos: 1 });
}
function setButton(i: number, b: number) {
  if (when.value.type === 'switch') setWhen({ ...when.value, buttons: when.value.buttons.map((x, j) => (j === i ? b : x)) });
}
const positions = computed(() => (when.value.type === 'axis' ? ['low', 'middle', 'high'] : ['off', 'on', 'on'].slice(0, when.value.buttons.length + 1)));

const command = computed(() => (props.action.do.type === 'mode' ? `${props.action.do.firmware}:${props.action.do.mode}` : props.action.do.type));
/** Mode numbers differ between vehicle types: this one is for another type. */
const foreign = computed(() => props.action.do.type === 'mode' && props.action.do.firmware !== props.firmware);
function setCommand(v: string) {
  const [fw, mode] = v.split(':');
  emit('change', { ...props.action, do: v === 'arm' || v === 'disarm' ? { type: v } : { type: 'mode', firmware: fw as Firmware, mode: Number(mode) } });
}
</script>

<template>
  <div class="action" :data-action="n">
    <select :value="kind" :aria-label="$t('joystick.triggerType')" @change="setKind(val($event))">
      <option v-for="k in ['button', 'switch3', 'axis']" :key="k" :value="k">{{ $t(`joystick.trigger.${k}`) }}</option>
    </select>
    <select v-if="when.type === 'axis'" :value="when.axis" :aria-label="$t('joystick.triggerInput')" @change="setWhen({ ...when, axis: Number(val($event)) } as ActionTrigger)">
      <option v-for="a in Math.max(axes, when.axis + 1)" :key="a" :value="a - 1">{{ $t('joystick.axis', { n: a }) }}</option>
    </select>
    <template v-else>
      <select v-for="(b, i) in when.buttons" :key="i" :value="b" :aria-label="$t('joystick.triggerInput')" @change="setButton(i, Number(val($event)))">
        <option v-for="x in Math.max(buttons, b + 1)" :key="x" :value="x - 1">{{ $t('joystick.button', { n: x }) }}</option>
      </select>
    </template>
    <select :value="when.pos" :aria-label="$t('joystick.triggerPosition')" @change="setWhen({ ...when, pos: Number(val($event)) } as ActionTrigger)">
      <option v-for="(p, i) in positions" :key="i" :value="i">{{ $t(`joystick.pos.${p}`, { n: when.type === 'switch' ? (when.buttons[i - 1] ?? 0) + 1 : 0 }) }}</option>
    </select>
    <span>→</span>
    <select :value="command" :aria-label="$t('joystick.command')" @change="setCommand(val($event))">
      <option value="arm">{{ $t('joystick.do.arm') }}</option>
      <option value="disarm">{{ $t('joystick.do.disarm') }}</option>
      <option v-if="foreign && action.do.type === 'mode'" :value="command">{{ modeName(action.do.firmware, action.do.mode) }} ({{ action.do.firmware }})</option>
      <option v-for="[m, name] in modeList(firmware)" :key="m" :value="`${firmware}:${m}`">{{ name }}</option>
    </select>
    <button @click="emit('detect')">{{ detecting ? $t('joystick.detecting') : $t('joystick.detect') }}</button>
    <button @click="emit('remove')">{{ $t('joystick.remove') }}</button>
    <span v-if="foreign" class="warn">{{ $t('joystick.foreign', { vehicle: firmware }) }}</span>
  </div>
</template>

<style scoped>
.action {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 0.6rem;
  padding: 0.35rem 0;
  border-top: 1px solid var(--border);
  font-size: 0.85rem;
}
.warn {
  color: var(--warn);
}
</style>
