<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { gamepadPreset, JOY_LIMITS as L, newAxis, newSwitch, sanitizeJoystickMapping, transmitterPreset, type ChannelSource, type JoystickAction, type JoystickMapping } from '@gcs/vehicle';
import ActionRow from '../components/joystick/ActionRow.vue';
import CalibrationPanel from '../components/joystick/CalibrationPanel.vue';
import ChannelRow from '../components/joystick/ChannelRow.vue';
import EditInput from '../components/EditInput.vue';
import { rcRoles } from '../composables/rcRoles.ts';
import { useJoystickStore } from '../stores/joystick.ts';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { errorText } from '../i18n/errors.ts';

const joy = useJoystickStore();
const link = useLinkStore();
const ps = useParamsStore();
onBeforeUnmount(joy.view());

const secure = window.isSecureContext;
const firmware = computed(() => (link.vehicle && link.vehicle.firmware !== 'unknown' ? link.vehicle.firmware : 'plane'));
const roles = computed(() => rcRoles(ps.params, ps.meta));
const vehicleUs = (ch: number) => link.vehicle?.rc.channels[ch - 1] ?? 0;
const mappedChannels = computed(() => joy.mapping.channels.flatMap((s, i) => (s ? [i + 1] : [])));

const edit = (p: Partial<JoystickMapping>) => joy.setMapping({ ...joy.mapping, ...p });
const setChannel = (i: number, s: ChannelSource | null) => edit({ channels: joy.mapping.channels.map((x, j) => (j === i ? s : x)) });
const setAction = (i: number, a: JoystickAction) => edit({ actions: joy.mapping.actions.map((x, j) => (j === i ? a : x)) });
const addAction = () => edit({ actions: [...joy.mapping.actions, { when: { type: 'switch', buttons: [0], pos: 1 }, do: { type: 'disarm' } }] });

function preset(ev: Event) {
  const el = ev.target as HTMLSelectElement;
  const { axes, buttons } = joy.input;
  if (el.value === 'transmitter') edit({ channels: transmitterPreset(axes.length, buttons.length).channels });
  else if (el.value === 'gamepad') edit({ channels: gamepadPreset((n) => ps.params.get(n)?.value).channels });
  else if (el.value === 'clear') edit({ ...sanitizeJoystickMapping(), calibration: joy.mapping.calibration });
  el.value = '';
}

/** Row waiting for the user to move something: c0.. = channels, a0.. = actions. */
const detecting = ref('');
let cancelDetect: () => void = () => undefined;
function detect(row: string, use: (d: { type: 'axis' | 'button'; index: number }) => void) {
  cancelDetect();
  if (detecting.value === row) {
    detecting.value = '';
    return;
  }
  detecting.value = row;
  cancelDetect = joy.detect((d) => {
    detecting.value = '';
    use(d);
  });
}
const detectChannel = (i: number) => detect(`c${i}`, (d) => setChannel(i, d.type === 'axis' ? newAxis(d.index) : newSwitch(d.index)));
const detectAction = (i: number) =>
  detect(`a${i}`, (d) => {
    const v = joy.input.axes[d.index] ?? 0;
    setAction(i, { ...joy.mapping.actions[i], when: d.type === 'axis' ? { type: 'axis', axis: d.index, pos: v < 0 ? 0 : 2 } : { type: 'switch', buttons: [d.index], pos: 1 } });
  });

const dialog = ref<HTMLDialogElement>();
const consent = ref(false);
const blocked = computed(() => joy.risks.some((r) => r.block));
const risky = (ch: number) => joy.risks.some((r) => r.channel === ch);
const error = ref('');
function openTake() {
  cancelDetect();
  detecting.value = '';
  consent.value = false;
  error.value = '';
  joy.prepare();
  dialog.value?.showModal();
}
async function take() {
  try {
    await joy.take(consent.value);
    if (joy.active) dialog.value?.close();
  } catch (e) {
    error.value = errorText(e);
  }
}
const setRate = (ev: Event) => {
  const v = (ev.target as HTMLInputElement).valueAsNumber;
  if (Number.isFinite(v)) joy.rate = Math.min(L.rate.max, Math.max(L.rate.min, v));
};
</script>

<template>
  <div class="joystick">
    <section class="card">
      <h2>{{ $t('joystick.heading') }}</h2>
      <p>{{ $t('joystick.intro') }}</p>
      <p v-if="!secure" class="warn">{{ $t('joystick.insecure') }}</p>
      <p v-else-if="!joy.devices.length" class="warn">{{ $t('joystick.noDevice') }}</p>
      <template v-else>
        <label class="device">
          {{ $t('joystick.device') }}
          <select v-model="joy.selected" :disabled="joy.active">
            <option v-for="d in joy.devices" :key="d.index" :value="d.index">{{ d.id }}</option>
          </select>
        </label>
        <div class="live">
          <div v-for="(v, i) in joy.input.axes" :key="i" class="axis">
            <span>{{ i + 1 }}</span>
            <span class="track"><span class="mark" :style="{ left: `${50 + 49 * Math.max(-1, Math.min(1, v))}%` }" /></span>
          </div>
        </div>
        <div class="buttons" :aria-label="$t('joystick.buttons')">
          <span v-for="(b, i) in joy.input.buttons" :key="i" :class="{ on: b }">{{ i + 1 }}</span>
        </div>
        <CalibrationPanel />
      </template>
    </section>

    <section class="card">
      <h2>{{ $t('joystick.control') }}</h2>
      <p>{{ $t('joystick.visible') }}</p>
      <ul v-if="joy.issues.length" class="issues">
        <li v-for="i in joy.issues" :key="i.id + i.param" :class="i.level">{{ $t(`joystick.issue.${i.id}`, { param: i.param, value: i.value }) }}</li>
      </ul>
      <p v-else-if="ps.state === 'ready'" class="ok">{{ $t('joystick.noIssues') }}</p>
      <p v-if="joy.lost" class="error" role="alert">{{ $t(`joystick.lost.${joy.lost}`) }}</p>
      <label class="check only"><input v-model="joy.only" type="checkbox" :disabled="joy.active" /> {{ $t('joystick.only') }}</label>
      <p v-if="joy.slow" class="warn">{{ $t('joystick.slow', { ms: joy.delay }) }}</p>
      <div class="row">
        <button v-if="!joy.active" class="primary" :disabled="!joy.canTake" @click="openTake">{{ $t('joystick.take') }}</button>
        <button v-else class="danger" @click="joy.release()">{{ $t('joystick.release') }}</button>
        <span v-if="joy.active" class="ok">{{ $t('joystick.inControl') }}</span>
        <span v-else-if="link.connection !== 'connected'" class="muted">{{ $t('joystick.needVehicle') }}</span>
        <span v-else-if="ps.state !== 'ready'" class="muted">{{ $t('joystick.needParams') }}</span>
        <span v-else-if="joy.grounded" class="error">{{ $t(`joystick.grounded.${joy.grounded}`) }}</span>
        <span v-else-if="joy.device && !joy.mapped" class="muted">{{ $t('joystick.needMapping') }}</span>
        <span v-else-if="joy.missing.length" class="warn">{{ $t('joystick.missing', { inputs: joy.missing.map((m) => $t(`joystick.${m.type}`, { n: m.index + 1 })).join(', ') }) }}</span>
        <label class="rate">{{ $t('joystick.rate') }} <EditInput type="number" v-bind="L.rate" :value="joy.rate" :disabled="joy.active" @change="setRate" /></label>
      </div>
      <p v-if="joy.active && link.snapshot?.status === 'lost'" class="warn">{{ $t('joystick.linkLost') }}</p>
      <p v-if="joy.notFollowed.length" class="warn">{{ $t('joystick.notFollowed', { channels: joy.notFollowed.join(', ') }) }}</p>
      <p v-if="joy.lastCommand" :class="joy.lastCommand.ok ? 'ok' : 'error'" role="status">{{ joy.lastCommand.text }}</p>
    </section>

    <fieldset :disabled="joy.active || !joy.device">
      <section class="card">
        <h2>{{ $t('joystick.channels') }}</h2>
        <p>{{ $t('joystick.channelsIntro') }}</p>
        <label class="device">
          {{ $t('joystick.preset') }}
          <select @change="preset">
            <option value="">{{ $t('joystick.presetChoose') }}</option>
            <option value="transmitter">{{ $t('joystick.presetTransmitter') }}</option>
            <option value="gamepad">{{ $t('joystick.presetGamepad') }}</option>
            <option value="clear">{{ $t('joystick.presetClear') }}</option>
          </select>
        </label>
        <div class="legend"><span>{{ $t('joystick.colOut') }}</span><span>{{ $t('joystick.colVehicle') }}</span></div>
        <ChannelRow
          v-for="(s, i) in joy.mapping.channels" :key="i" :ch="i + 1" :source="s" :role="roles.get(i + 1) ?? ''" :us="joy.output[i] ?? 0" :vehicle="vehicleUs(i + 1)"
          :axes="joy.input.axes.length" :buttons="joy.input.buttons.length" :throttle="joy.throttleChannel === i + 1" :detecting="detecting === `c${i}`" :off="joy.notFollowed.includes(i + 1)"
          @change="setChannel(i, $event)" @detect="detectChannel(i)"
        />
      </section>

      <section class="card">
        <h2>{{ $t('joystick.actions') }}</h2>
        <p>{{ $t('joystick.actionsIntro') }}</p>
        <ActionRow
          v-for="(a, i) in joy.mapping.actions" :key="i" :n="i + 1" :action="a" :axes="joy.input.axes.length" :buttons="joy.input.buttons.length" :firmware="firmware" :detecting="detecting === `a${i}`"
          @change="setAction(i, $event)" @remove="edit({ actions: joy.mapping.actions.filter((_, j) => j !== i) })" @detect="detectAction(i)"
        />
        <button class="add" @click="addAction">{{ $t('joystick.addAction') }}</button>
      </section>
    </fieldset>

    <dialog ref="dialog" class="card" @close="joy.cancelPrepare()">
      <h2>{{ $t('joystick.takeTitle') }}</h2>
      <p>{{ link.vehicle?.armed ? $t('joystick.takeArmed') : $t('joystick.takeDisarmed') }}</p>
      <table>
        <thead><tr><th>{{ $t('joystick.channel') }}</th><th>{{ $t('joystick.colVehicle') }}</th><th>{{ $t('joystick.colOut') }}</th></tr></thead>
        <tbody>
          <tr v-for="ch in mappedChannels" :key="ch" :class="{ warn: risky(ch) }">
            <td>{{ ch }} {{ roles.get(ch) }}</td><td>{{ vehicleUs(ch) || '—' }}</td><td>{{ joy.output[ch - 1] || '—' }}</td>
          </tr>
        </tbody>
      </table>
      <ul v-if="joy.risks.length" class="issues">
        <li v-for="r in joy.risks" :key="r.kind + r.channel" :class="r.block ? 'error' : 'warn'">{{ $t(`joystick.risk.${r.kind}`, { n: r.channel }) }}</li>
      </ul>
      <label class="check consent"><input v-model="consent" type="checkbox" /> {{ $t('joystick.consent') }}</label>
      <p v-if="error" class="error">{{ error }}</p>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="primary" :disabled="!joy.canTake || blocked || !consent" @click="take">{{ $t('joystick.take') }}</button>
      </footer>
    </dialog>
  </div>
</template>

<style scoped>
.joystick,
fieldset {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.joystick {
  max-width: 75rem;
}
fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
p {
  margin: 0 0 0.75rem;
}
.ok { color: var(--ok); }
.warn { color: var(--warn); }
.error { color: var(--error); }
.info { color: var(--muted); }
.issues {
  margin: 0 0 0.75rem;
  padding-left: 1.25rem;
}
.device,
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}
.only {
  margin-bottom: 0.75rem;
}
.device select {
  max-width: 100%;
}
.rate {
  margin-left: auto;
}
.live {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
  gap: 0.4rem 1rem;
  font-size: 0.8rem;
}
.axis {
  display: grid;
  grid-template-columns: 1.5rem 1fr;
  align-items: center;
}
.track {
  position: relative;
  height: 0.7rem;
  background: var(--border);
  border-radius: 0.2rem;
}
.mark {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0.25rem;
  margin-left: -0.125rem;
  background: var(--accent);
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-top: 0.75rem;
  font-size: 0.75rem;
}
.buttons span {
  min-width: 1.75rem;
  padding: 0.1rem 0.25rem;
  text-align: center;
  border: 1px solid var(--border);
  border-radius: 0.25rem;
}
.buttons .on {
  background: var(--accent);
  color: #fff;
}
.legend {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  font-size: 0.75rem;
  color: var(--muted);
}
.add {
  margin-top: 0.5rem;
}
dialog {
  color: var(--text);
  width: min(32rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
dialog table {
  width: 100%;
  margin-bottom: 0.75rem;
  font-size: 0.85rem;
}
dialog th,
dialog td {
  text-align: left;
}
dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
</style>
