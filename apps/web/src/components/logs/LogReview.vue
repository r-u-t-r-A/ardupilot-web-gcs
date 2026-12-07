<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_PARAM_TYPE } from '@gcs/mavlink';
import { errorText, eventName, wallClock, type Series } from '@gcs/dflog';
import { formatParamFile, modeName, type Firmware } from '@gcs/vehicle';
import { useLogsStore } from '../../stores/logs.ts';
import { describe, MAX_PER_PANEL, PRESETS, presetSeries, SERIES_DARK, SERIES_LIGHT, seriesKey, unitLabel, type PlotSeries } from '../../logs/plotting.ts';
import type { SeriesRequest } from '../../worker/dflog.worker.ts';
import { kib, logTime, saveFile } from '../../format.ts';
import LogPlots, { type Panel } from './LogPlots.vue';
import LogMap from './LogMap.vue';

const { t } = useI18n();
const ls = useLogsStore();
const log = computed(() => ls.opened);
const s = computed(() => log.value?.summary);

// ---- open ----
const dragging = ref(false);
async function openFile(file?: File) {
  if (!file) return;
  await ls.openLog(file.name, new Uint8Array(await file.arrayBuffer()));
}
function onPick(ev: Event) {
  const input = ev.target as HTMLInputElement;
  openFile(input.files?.[0]);
  input.value = '';
}
function onDrop(ev: DragEvent) {
  dragging.value = false;
  openFile(ev.dataTransfer?.files[0]);
}

// ---- selection ----
const selected = ref<PlotSeries[]>([]);
const selError = ref('');
const isSelected = (r: SeriesRequest) => selected.value.some((x) => x.key === seriesKey(r));
function add(r: SeriesRequest): boolean {
  if (!log.value || isSelected(r)) return true;
  const d = describe(log.value.types, r);
  if (!d) return false;
  const used = new Set(selected.value.filter((x) => x.panel === d.panel).map((x) => x.slot));
  const slot = [...Array(MAX_PER_PANEL).keys()].find((i) => !used.has(i));
  if (slot === undefined) {
    selError.value = t('logs.review.panelFull', { n: MAX_PER_PANEL, unit: unitLabel(d.unit) || d.type });
    return false;
  }
  selected.value = [...selected.value, { ...d, slot }];
  return true;
}
function toggle(r: SeriesRequest) {
  selError.value = '';
  if (isSelected(r)) selected.value = selected.value.filter((x) => x.key !== seriesKey(r));
  else add(r);
}
const presets = computed(() => (log.value ? PRESETS.filter((p) => presetSeries(log.value!.types, p.key).length) : []));
function applyPreset(key: string) {
  selError.value = '';
  selected.value = [];
  for (const r of presetSeries(log.value!.types, key)) add(r);
}
watch(log, (l) => {
  selected.value = [];
  view.value = undefined;
  cursor.value = undefined;
  zoom.value = undefined;
  if (l && presets.value.length) applyPreset(presets.value[0].key);
});

// ---- field tree ----
const search = ref('');
const shownTypes = computed(() => {
  const q = search.value.trim().toLowerCase();
  const types = log.value?.types ?? [];
  return types
    .map((ty) => ({ ty, fields: ty.columns.map((c, i) => ({ c, i })).filter(({ c, i }) => ty.numeric[i] && (!q || ty.name.toLowerCase().includes(q) || c.toLowerCase().includes(q))) }))
    .filter((x) => x.fields.length);
});

// ---- data ----
const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
const palette = dark ? SERIES_DARK : SERIES_LIGHT;
const zoom = ref<[number, number]>();
const view = ref<[number, number]>();
const cursor = ref<number>();
const data = shallowRef(new Map<string, Series>());
let fetchSeq = 0;
async function fetchData() {
  const r = ls.reader;
  if (!r || !selected.value.length) {
    data.value = new Map();
    return;
  }
  const seq = ++fetchSeq;
  const reqs = selected.value.map(({ type, field, instance }) => ({ type, field, instance }));
  const out = await r.series(reqs, 4000, zoom.value?.[0], zoom.value?.[1]);
  if (seq !== fetchSeq) return; // a newer request superseded this one
  data.value = new Map(selected.value.map((x, i) => [x.key, out[i]]));
}
watch(selected, fetchData);
let zoomTimer: ReturnType<typeof setTimeout> | undefined;
function onZoom(t0: number, t1: number) {
  zoom.value = [t0, t1];
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(fetchData, 120);
}
const panels = computed<Panel[]>(() => {
  const groups = new Map<string, Panel>();
  for (const x of selected.value) {
    const d = data.value.get(x.key);
    if (!d) continue;
    let p = groups.get(x.panel);
    if (!p) groups.set(x.panel, (p = { key: x.panel, unit: unitLabel(x.unit), series: [] }));
    p.series.push({ key: x.key, label: x.label, color: palette[x.slot], data: d });
  }
  return [...groups.values()];
});
const plots = ref<InstanceType<typeof LogPlots>>();

// ---- modes, events, messages ----
const fw = computed(() => (s.value?.vehicle ?? 'unknown') as Firmware);
const modes = computed(() => (s.value?.modes ?? []).map((m) => ({ t: m.t, name: modeName(fw.value, m.mode) })));
const events = computed(() => (s.value?.events ?? []).map((e) => ({ t: e.t, name: eventName(e.id) })));
type Item = { t: number; kind: 'msg' | 'mode' | 'event' | 'error'; text: string };
const items = computed<Item[]>(() => {
  if (!s.value) return [];
  return [
    ...s.value.messages.map((m) => ({ t: m.t, kind: 'msg' as const, text: m.text })),
    ...modes.value.map((m) => ({ t: m.t, kind: 'mode' as const, text: t('logs.review.modeChange', { mode: m.name }) })),
    ...events.value.map((e) => ({ t: e.t, kind: 'event' as const, text: e.name })),
    ...s.value.errors.map((e) => ({ t: e.t, kind: 'error' as const, text: errorText(e.subsys, e.code) })),
  ].sort((a, b) => a.t - b.t);
});
function jump(at: number) {
  const span = Math.max(10, ((zoom.value?.[1] ?? s.value!.end) - (zoom.value?.[0] ?? s.value!.start)) / 4);
  view.value = [at - span / 2, at + span / 2];
}

// ---- params ----
const paramSearch = ref('');
const params = computed(() => {
  const q = paramSearch.value.trim().toUpperCase();
  return Object.entries(s.value?.params ?? {}).filter(([n]) => !q || n.includes(q)).sort(([a], [b]) => a.localeCompare(b));
});
function saveParams() {
  const list = Object.entries(s.value!.params).map(([name, value]) => ({ name, value, type: MAV_PARAM_TYPE.MAV_PARAM_TYPE_REAL32 }));
  saveFile(log.value!.name.replace(/\.bin$/i, '') + '.param', formatParamFile(list, `Parameters from log ${log.value!.name}`), 'text/plain');
}

const tab = ref<'map' | 'messages' | 'params'>('map');
const started = computed(() => (s.value ? wallClock(s.value, s.value.start) : undefined));
</script>

<template>
  <section class="card open" :class="{ dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop">
    <div class="openrow">
      <label class="button">
        {{ $t('logs.review.open') }}
        <input type="file" accept=".bin,.BIN" hidden @change="onPick" />
      </label>
      <span class="muted small">{{ ls.opening ? $t('logs.review.opening') : $t('logs.review.dropHint') }}</span>
    </div>
    <p v-if="ls.openError" class="err">{{ ls.openError }}</p>
    <dl v-if="log && s" class="summary">
      <dt>{{ $t('logs.review.file') }}</dt><dd>{{ log.name }} ({{ kib(log.bytes) }})</dd>
      <dt>{{ $t('logs.review.firmware') }}</dt><dd>{{ s.firmware ?? '—' }}</dd>
      <dt>{{ $t('logs.review.duration') }}</dt><dd>{{ logTime(s.end - s.start, 0) }}<template v-if="started"> · {{ started.toLocaleString() }}</template></dd>
      <template v-if="log.skipped"><dt>{{ $t('logs.review.damaged') }}</dt><dd class="warn">{{ $t('logs.review.skipped', { n: log.skipped }) }}</dd></template>
    </dl>
  </section>

  <div v-if="log && s" class="review">
    <aside class="card tree">
      <input v-model="search" :placeholder="$t('logs.review.search')" :aria-label="$t('logs.review.search')" />
      <div class="types">
        <details v-for="{ ty, fields } in shownTypes" :key="ty.name" :open="!!search">
          <summary><strong>{{ ty.name }}</strong> <span class="muted">{{ ty.count }}</span></summary>
          <div v-for="{ c, i } in fields" :key="c" class="field">
            <span class="fname">{{ c }}<span v-if="ty.units[i]" class="unit">{{ unitLabel(ty.units[i]) }}</span></span>
            <template v-if="ty.instances.length > 1">
              <label v-for="inst in ty.instances" :key="inst" class="inst">
                <input type="checkbox" :checked="isSelected({ type: ty.name, field: c, instance: inst })" @change="toggle({ type: ty.name, field: c, instance: inst })" />{{ inst }}
              </label>
            </template>
            <input v-else type="checkbox" :aria-label="`${ty.name}.${c}`" :checked="isSelected({ type: ty.name, field: c })" @change="toggle({ type: ty.name, field: c })" />
          </div>
        </details>
      </div>
    </aside>
    <div class="main">
      <section class="card">
        <div class="toolbar">
          <select :aria-label="$t('logs.review.preset')" @change="applyPreset(($event.target as HTMLSelectElement).value)">
            <option value="" disabled selected>{{ $t('logs.review.preset') }}</option>
            <option v-for="p in presets" :key="p.key" :value="p.key">{{ $t(`logs.preset.${p.key}`) }}</option>
          </select>
          <button :disabled="!zoom" @click="plots?.resetZoom()">{{ $t('logs.review.resetZoom') }}</button>
          <button :disabled="!selected.length" @click="selected = []">{{ $t('logs.review.clear') }}</button>
          <span class="muted small">{{ $t('logs.review.zoomHint') }}</span>
        </div>
        <p v-if="selError" class="warn">{{ selError }}</p>
        <p v-if="!selected.length" class="muted">{{ $t('logs.review.pick') }}</p>
        <LogPlots v-else ref="plots" :panels="panels" :modes="modes" :events="events" :start="s.start" :end="s.end" :window="view" @cursor="cursor = $event" @zoom="onZoom" />
      </section>
      <section class="card">
        <div class="tabs" role="tablist">
          <button v-for="k in ['map', 'messages', 'params'] as const" :key="k" role="tab" :aria-selected="tab === k" :class="{ active: tab === k }" @click="tab = k">{{ $t(`logs.review.tab.${k}`) }}</button>
        </div>
        <LogMap v-if="tab === 'map'" :track="s.track" :cursor="cursor" />
        <div v-else-if="tab === 'messages'" class="items">
          <button v-for="(it, i) in items" :key="i" class="item" :class="it.kind" @click="jump(it.t)">
            <span class="time">{{ logTime(it.t) }}</span><span class="kind">{{ $t(`logs.review.kind.${it.kind}`) }}</span><span>{{ it.text }}</span>
          </button>
          <p v-if="!items.length" class="muted">{{ $t('logs.review.noMessages') }}</p>
        </div>
        <div v-else class="params">
          <div class="toolbar">
            <input v-model="paramSearch" :placeholder="$t('logs.review.searchParams')" :aria-label="$t('logs.review.searchParams')" />
            <button :disabled="!params.length" @click="saveParams">{{ $t('logs.review.saveParams') }}</button>
            <span class="muted small">{{ $t('logs.review.paramCount', { n: Object.keys(s.params).length }) }}</span>
          </div>
          <table>
            <tbody>
              <tr v-for="[n, v] in params" :key="n"><td><code>{{ n }}</code></td><td class="num">{{ v }}</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.open.dragging {
  outline: 2px dashed var(--accent);
}
.openrow {
  display: flex;
  gap: 1rem;
  align-items: center;
  flex-wrap: wrap;
}
.button {
  display: inline-block;
  font-size: 0.875rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
  font-weight: 600;
  cursor: pointer;
}
.small {
  font-size: 0.8rem;
}
.summary {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 1rem;
  margin: 0.75rem 0 0;
  font-size: 0.875rem;
}
.summary dt {
  color: var(--muted);
}
.summary dd {
  margin: 0;
}
.review {
  display: grid;
  grid-template-columns: 16rem minmax(0, 1fr);
  gap: 1rem;
  margin-top: 1rem;
  align-items: start;
}
.tree {
  position: sticky;
  top: 0;
  max-height: calc(100vh - 9rem);
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem;
}
.tree input:not([type='checkbox']) {
  width: 100%;
}
.types {
  overflow-y: auto;
  font-size: 0.85rem;
}
.types summary {
  cursor: pointer;
  padding: 0.15rem 0;
}
.field {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.1rem 0 0.1rem 1rem;
}
.fname {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.unit {
  color: var(--muted);
  margin-left: 0.35rem;
}
.inst {
  display: flex;
  align-items: center;
  gap: 0.15rem;
  font-size: 0.75rem;
  color: var(--muted);
}
.main {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-width: 0;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  align-items: center;
  margin-bottom: 0.75rem;
}
.tabs {
  display: flex;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
}
.tabs button {
  background: transparent;
  border-color: transparent;
}
.tabs button.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.items {
  max-height: 24rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
.item {
  display: grid;
  grid-template-columns: 5rem 4.5rem 1fr;
  gap: 0.5rem;
  text-align: left;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  padding: 0.3rem 0.25rem;
  font-size: 0.85rem;
}
.item:hover {
  background: var(--accent-bg);
}
.time {
  font-family: var(--mono);
  color: var(--muted);
}
.kind {
  color: var(--muted);
  font-size: 0.75rem;
}
.item.error .kind,
.item.error span:last-child {
  color: var(--error);
}
.params table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.85rem;
}
.params {
  max-height: 24rem;
  overflow-y: auto;
}
.params td {
  padding: 0.2rem 0.5rem;
  border-top: 1px solid var(--border);
}
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.warn {
  color: var(--warn);
}
.err {
  color: var(--error);
}
@media (max-width: 60rem) {
  .review {
    grid-template-columns: 1fr;
  }
  .tree {
    position: static;
    max-height: 20rem;
  }
}
</style>
