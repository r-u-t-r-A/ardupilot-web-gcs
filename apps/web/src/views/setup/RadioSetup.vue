<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_DATA_STREAM } from '@gcs/mavlink';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamList from '../../components/setup/ParamList.vue';

const { t } = useI18n();
/**
 * Radio calibration, done on the GCS as Mission Planner does (ConfigRadioInput.cs): record
 * each channel's extremes while the user moves every stick and switch, then take trims
 * with sticks centred and throttle down. Results are staged, not written, so they can be
 * reviewed. Unlike Mission Planner, channels that barely moved (not connected) are skipped.
 */
const link = useLinkStore();
const ps = useParamsStore();
const rc = computed(() => link.vehicle?.rc.channels ?? []);
const count = computed(() => Math.min(16, rc.value.length));
const hasRc = computed(() => rc.value.some((x) => x > 0));

const recording = ref(false);
const mins = ref<number[]>([]);
const maxs = ref<number[]>([]);
const summary = ref<{ ch: number; min: number; max: number; trim: number }[]>();
const dialog = ref<HTMLDialogElement>();
const MIN_TRAVEL = 100; // µs: less than this and the channel is treated as not connected

const FAST = 10;
const NORMAL = 4;
const setRate = (hz: number) => link.call('setStreamRate', MAV_DATA_STREAM.MAV_DATA_STREAM_RC_CHANNELS, hz).catch(() => undefined);

function start() {
  summary.value = undefined;
  mins.value = rc.value.map((x) => (x > 0 ? x : 3000));
  maxs.value = rc.value.map((x) => (x > 0 ? x : 0));
  recording.value = true;
  void setRate(FAST);
}
watch(rc, (ch) => {
  if (!recording.value) return;
  ch.forEach((x, i) => {
    if (x < 800 || x > 2200) return; // ignore glitches / unused
    if (x < (mins.value[i] ?? 3000)) mins.value[i] = x;
    if (x > (maxs.value[i] ?? 0)) maxs.value[i] = x;
  });
});
function finish() {
  dialog.value?.showModal();
}
function save() {
  dialog.value?.close();
  recording.value = false;
  void setRate(NORMAL);
  const out: { ch: number; min: number; max: number; trim: number }[] = [];
  for (let i = 0; i < count.value; i++) {
    const min = mins.value[i];
    const max = maxs.value[i];
    if (!(max - min >= MIN_TRAVEL) || !ps.params.has(`RC${i + 1}_MIN`)) continue;
    const trim = Math.min(max, Math.max(min, rc.value[i] || 1500));
    out.push({ ch: i + 1, min, max, trim });
    ps.pending.set(`RC${i + 1}_MIN`, min);
    ps.pending.set(`RC${i + 1}_MAX`, max);
    ps.pending.set(`RC${i + 1}_TRIM`, trim);
  }
  summary.value = out;
}
function cancel() {
  recording.value = false;
  void setRate(NORMAL);
}
onBeforeUnmount(() => recording.value && cancel());

const pct = (us: number) => Math.min(100, Math.max(0, ((us - 800) / 1400) * 100));
const roles = computed(() => {
  const r = new Map<number, string>();
  for (const [p, label] of [['RCMAP_ROLL', 'roll'], ['RCMAP_PITCH', 'pitch'], ['RCMAP_THROTTLE', 'throttle'], ['RCMAP_YAW', 'yaw']] as const) {
    const ch = ps.params.get(p)?.value;
    if (ch) r.set(ch, t(`flight.role.${label}`));
  }
  return r;
});
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.radio.title') }}</h2>
    <p v-if="!hasRc" class="warn-text">{{ $t('setup.radio.noRc') }}</p>
    <template v-else>
      <p class="muted">{{ recording ? $t('setup.radio.moving') : $t('setup.radio.intro') }}</p>
      <div class="actions">
        <button v-if="!recording" class="primary" @click="start">{{ $t('setup.radio.start') }}</button>
        <template v-else>
          <button class="primary" @click="finish">{{ $t('setup.radio.finish') }}</button>
          <button @click="cancel">{{ $t('params.cancel') }}</button>
        </template>
      </div>
      <div class="bars">
        <div v-for="i in count" :key="i" class="bar-row">
          <span class="n">RC{{ i }}</span>
          <span class="role">{{ roles.get(i) }}</span>
          <span class="track">
            <span v-if="recording && maxs[i - 1] > mins[i - 1]" class="range" :style="{ left: `${pct(mins[i - 1])}%`, width: `${pct(maxs[i - 1]) - pct(mins[i - 1])}%` }" />
            <span class="pos" :style="{ left: `${pct(rc[i - 1])}%` }" />
          </span>
          <span class="us">{{ rc[i - 1] || '—' }}</span>
          <span class="mm">{{ recording && maxs[i - 1] > mins[i - 1] ? `${mins[i - 1]}–${maxs[i - 1]}` : '' }}</span>
        </div>
      </div>
      <div v-if="summary" class="summary">
        <p :class="summary.length ? 'ok' : 'warn-text'">{{ summary.length ? $t('setup.radio.staged', { n: summary.length }) : $t('setup.radio.nothing') }}</p>
        <table v-if="summary.length">
          <thead><tr><th>{{ $t('setup.radio.ch') }}</th><th>{{ $t('setup.radio.min') }}</th><th>{{ $t('setup.radio.trim') }}</th><th>{{ $t('setup.radio.max') }}</th></tr></thead>
          <tbody><tr v-for="s in summary" :key="s.ch"><td>RC{{ s.ch }}</td><td>{{ s.min }}</td><td>{{ s.trim }}</td><td>{{ s.max }}</td></tr></tbody>
        </table>
      </div>
    </template>
    <dialog ref="dialog" class="card">
      <p>{{ $t('setup.radio.centre') }}</p>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="primary" @click="save">{{ $t('params.ok') }}</button>
      </footer>
    </dialog>
  </section>
  <section class="card">
    <h2>{{ $t('setup.radio.channels') }}</h2>
    <ParamList :names="['RCMAP_ROLL', 'RCMAP_PITCH', 'RCMAP_THROTTLE', 'RCMAP_YAW', 'RC1_REVERSED', 'RC2_REVERSED', 'RC3_REVERSED', 'RC4_REVERSED', 'RC_PROTOCOLS']" />
  </section>
</template>

<style scoped>
.actions {
  display: flex;
  gap: 0.5rem;
  margin: 0.5rem 0 1rem;
}
.bars {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.bar-row {
  display: grid;
  grid-template-columns: 2.6rem 5rem 1fr 3rem 6.5rem;
  gap: 0.6rem;
  align-items: center;
  font-size: 0.82rem;
}
.n,
.us,
.mm {
  font-family: var(--mono);
}
.track {
  position: relative;
  height: 0.9rem;
  background: var(--border);
  border-radius: 0.25rem;
}
.range {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--accent) 35%, transparent);
  border-left: 2px solid var(--accent);
  border-right: 2px solid var(--accent);
}
.pos {
  position: absolute;
  top: -0.15rem;
  bottom: -0.15rem;
  width: 3px;
  margin-left: -1px;
  background: var(--text);
  transition: left 0.08s linear;
}
.summary table {
  border-collapse: collapse;
  font-family: var(--mono);
  font-size: 0.8rem;
}
.summary td,
.summary th {
  padding: 0.15rem 0.8rem 0.15rem 0;
  text-align: left;
}
.ok {
  color: var(--ok);
}
.warn-text {
  color: var(--warn);
}
dialog {
  color: var(--text);
  width: min(28rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
</style>
