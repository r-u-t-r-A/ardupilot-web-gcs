<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { MAG_CAL_STATUS } from '@gcs/mavlink';
import { describeDeviceId, formatParamValue, isMagCalFailure } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useCalStore } from '../../stores/cal.ts';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from '../../components/setup/ParamCell.vue';
import ParamList from '../../components/setup/ParamList.vue';

const link = useLinkStore();
const cal = useCalStore();
const ps = useParamsStore();
const compass = computed(() => cal.state.compass);

/** Parameter names for compass 1..3 (ArduPilot numbers the second and third with a suffix). */
const names = (i: number) => {
  const s = i === 0 ? '' : String(i + 1);
  return {
    devId: `COMPASS_DEV_ID${s}`, use: `COMPASS_USE${s}`, ext: i === 0 ? 'COMPASS_EXTERNAL' : `COMPASS_EXTERN${s}`,
    orient: `COMPASS_ORIENT${s}`, ofs: ['X', 'Y', 'Z'].map((a) => `COMPASS_OFS${s}_${a}`),
  };
};
const compasses = computed(() =>
  [0, 1, 2]
    .filter((i) => (ps.params.get(names(i).devId)?.value ?? 0) !== 0)
    .map((i) => ({ i, n: names(i), device: describeDeviceId(ps.params.get(names(i).devId)!.value, 'compass') })),
);
const fmt = (name: string) => {
  const p = ps.params.get(name);
  return p ? formatParamValue(p.type, p.value) : '—';
};
const statusName = (s: MAG_CAL_STATUS) => (MAG_CAL_STATUS[s] ?? String(s)).replace('MAG_CAL_', '').replace(/_/g, ' ').toLowerCase();
const anyFailed = computed(() => compass.value.reports.some((r) => isMagCalFailure(r.status)));
const notSaved = computed(() => compass.value.reports.some((r) => r.status === MAG_CAL_STATUS.MAG_CAL_SUCCESS && !r.autosaved));
const accepted = ref(false);

watch(() => compass.value.phase, (p) => {
  if (p !== 'done') return;
  // New offsets are saved by the autopilot; read them back, and a reboot applies them.
  void link.call('readParams', compasses.value.flatMap((c) => c.n.ofs));
  if (compass.value.reports.some((r) => r.autosaved)) ps.rebootNeeded = true;
});
async function start() {
  accepted.value = false;
  await link.call('startCompass');
}
async function accept() {
  await link.call('acceptCompass');
  accepted.value = true;
  ps.rebootNeeded = true;
  void link.call('readParams', compasses.value.flatMap((c) => c.n.ofs));
}
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.compass.title') }}</h2>
    <p v-if="!compasses.length">{{ $t('setup.compass.none') }}</p>
    <div v-else class="table">
      <div class="row head">
        <span>#</span><span>{{ $t('setup.compass.device') }}</span><span>{{ $t('setup.compass.use') }}</span>
        <span>{{ $t('setup.compass.external') }}</span><span>{{ $t('setup.compass.orientation') }}</span><span>{{ $t('setup.compass.offsets') }}</span>
      </div>
      <div v-for="c in compasses" :key="c.i" class="row">
        <span class="n">{{ c.i + 1 }}</span>
        <span class="dev">{{ c.device }}</span>
        <ParamCell :name="c.n.use" />
        <ParamCell :name="c.n.ext" />
        <ParamCell :name="c.n.orient" />
        <span class="ofs">{{ c.n.ofs.map(fmt).join(', ') }}</span>
      </div>
    </div>
  </section>

  <section v-if="compasses.length" class="card">
    <h2>{{ $t('setup.compass.calibrate') }}</h2>
    <p class="muted">{{ $t('setup.compass.intro') }}</p>
    <ParamList :names="['COMPASS_CAL_FIT']" />
    <div class="actions">
      <button v-if="compass.phase !== 'running'" class="primary" :disabled="!link.vehicle || link.vehicle.armed" @click="start">
        {{ compass.phase === 'idle' ? $t('setup.compass.start') : $t('setup.accel.again') }}
      </button>
      <button v-else class="danger" @click="link.call('cancelCompass')">{{ $t('setup.compass.cancel') }}</button>
      <button v-if="notSaved && !accepted" @click="accept">{{ $t('setup.compass.accept') }}</button>
    </div>

    <div v-for="c in compasses" :key="c.i" class="progress">
      <span>{{ $t('setup.compass.n', { n: c.i + 1 }) }}</span>
      <template v-for="p in [compass.progress.find((x) => x.id === c.i)]" :key="c.i">
        <span class="track"><span :style="{ width: `${p?.pct ?? 0}%` }" :class="{ fail: compass.reports.find((r) => r.id === c.i && isMagCalFailure(r.status)) }" /></span>
        <span class="pct">{{ p ? `${p.pct}%` : '' }}</span>
      </template>
      <template v-for="r in [compass.reports.find((x) => x.id === c.i)]" :key="`r${c.i}`">
        <span v-if="r" class="report" :class="isMagCalFailure(r.status) ? 'bad' : 'ok'">
          {{ statusName(r.status) }} · {{ $t('setup.compass.fitness', { f: r.fitness.toFixed(1) }) }}
          · {{ r.offsets.map((o) => o.toFixed(0)).join(', ') }}
          <template v-if="r.autosaved"> · {{ $t('setup.compass.saved') }}</template>
        </span>
      </template>
    </div>
    <p v-if="compass.phase === 'done' && !anyFailed" class="ok">{{ $t('setup.compass.success') }}</p>
    <p v-if="anyFailed" class="bad">{{ $t('setup.compass.failed') }}</p>
    <p v-if="compass.phase === 'cancelled'" class="muted">{{ $t('setup.compass.cancelled') }}</p>
    <p v-if="compass.error" class="bad">{{ compass.error }}</p>
  </section>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 1.5rem minmax(12rem, 1fr) 7rem 9rem 10rem 10rem;
  gap: 0.6rem;
  align-items: center;
  padding: 0.45rem 0;
  border-bottom: 1px solid var(--border);
  font-size: 0.85rem;
}
.head {
  color: var(--muted);
  font-size: 0.72rem;
  text-transform: uppercase;
}
.dev,
.ofs {
  font-family: var(--mono);
  font-size: 0.78rem;
}
.actions {
  display: flex;
  gap: 0.5rem;
  margin: 0.75rem 0;
}
.progress {
  display: grid;
  grid-template-columns: 6rem 1fr 3rem;
  gap: 0.25rem 0.75rem;
  align-items: center;
  margin: 0.5rem 0;
  font-size: 0.85rem;
}
.track {
  height: 0.8rem;
  background: var(--border);
  border-radius: 0.25rem;
  overflow: hidden;
}
.track > span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.track > span.fail {
  background: var(--error);
}
.pct {
  font-family: var(--mono);
  text-align: right;
}
.report {
  grid-column: 2 / -1;
  font-size: 0.8rem;
}
.ok {
  color: var(--ok);
}
.bad {
  color: var(--error);
}
</style>
