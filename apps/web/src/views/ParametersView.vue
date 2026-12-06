<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { diffParams, formatParamFile, formatParamValue, parseParamFile, storedValue, type Param, type ParamDiff } from '@gcs/vehicle';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { versionString } from '../format.ts';
import ParamValueEditor from '../components/params/ParamValueEditor.vue';
import BitmaskDialog from '../components/params/BitmaskDialog.vue';
import CompareDialog from '../components/params/CompareDialog.vue';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();

// ---- filtering -------------------------------------------------------------------
const query = ref('');
const pendingOnly = ref(false);
const nonDefault = ref(false);

const sorted = computed(() => [...ps.params.values()].sort((a, b) => (a.name < b.name ? -1 : 1)));
const rows = computed<Param[]>(() => {
  const q = query.value.trim().toUpperCase();
  const meta = ps.meta;
  return sorted.value.filter((p) => {
    if (pendingOnly.value && !ps.pending.has(p.name) && !ps.writeErrors.has(p.name)) return false;
    if (nonDefault.value && (p.defaultValue === undefined || storedValue(p.type, p.defaultValue) === storedValue(p.type, p.value))) return false;
    if (!q) return true;
    if (p.name.includes(q)) return true;
    const m = meta[p.name];
    return !!m && (m.displayName.toUpperCase().includes(q) || m.description.toUpperCase().includes(q));
  });
});

// ---- virtual scrolling: only the visible rows exist in the DOM ---------------------
const ROW_REM = 2.25;
const OVERSCAN = 8;
const scroller = ref<HTMLElement>();
const rowPx = ref(36);
const scrollTop = ref(0);
const viewHeight = ref(600);
const measure = () => {
  rowPx.value = parseFloat(getComputedStyle(document.documentElement).fontSize) * ROW_REM;
  viewHeight.value = scroller.value?.clientHeight ?? 600;
};
let ro: ResizeObserver | undefined;
onMounted(() => {
  measure();
  ro = new ResizeObserver(measure);
  if (scroller.value) ro.observe(scroller.value);
});
onBeforeUnmount(() => ro?.disconnect());
const first = computed(() => Math.max(0, Math.floor(scrollTop.value / rowPx.value) - OVERSCAN));
const visible = computed(() => rows.value.slice(first.value, first.value + Math.ceil(viewHeight.value / rowPx.value) + 2 * OVERSCAN));

// ---- selection & detail -----------------------------------------------------------
const selectedName = ref<string>();
const selected = computed(() => (selectedName.value ? ps.params.get(selectedName.value) : undefined));
const selectedMeta = computed(() => (selectedName.value ? ps.meta[selectedName.value] : undefined));

function rangeWarning(p: Param): string | undefined {
  const r = ps.meta[p.name]?.range;
  const v = ps.pending.get(p.name) ?? p.value;
  if (r && (v < r.low || v > r.high)) return t('params.outOfRange', { low: r.low, high: r.high });
}
const differsFromDefault = (p: Param) =>
  p.defaultValue !== undefined && storedValue(p.type, p.defaultValue) !== storedValue(p.type, p.value);

function onUpdate(name: string, v: number | undefined) {
  if (v === undefined) ps.pending.delete(name);
  else ps.pending.set(name, v);
  ps.writeErrors.delete(name);
}

// ---- bitmask dialog ---------------------------------------------------------------
const bitsFor = ref<string>();
const bitsDialog = ref<InstanceType<typeof BitmaskDialog>>();
async function editBits(name: string) {
  bitsFor.value = name;
  await nextTick();
  bitsDialog.value?.open();
}
function bitsDone(v: number | null) {
  const p = bitsFor.value ? ps.params.get(bitsFor.value) : undefined;
  if (v !== null && p) onUpdate(p.name, storedValue(p.type, v) === storedValue(p.type, p.value) ? undefined : v);
  bitsFor.value = undefined;
}

// ---- files ------------------------------------------------------------------------
const fileInput = ref<HTMLInputElement>();
const compare = ref<{ fileName: string; diffs: ParamDiff[]; skipped: number; errors: string[] }>();
const compareDialog = ref<InstanceType<typeof CompareDialog>>();
const notice = ref('');

async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // allow re-selecting the same file
  if (!file) return;
  const parsed = parseParamFile(await file.text());
  compare.value = {
    fileName: file.name,
    diffs: diffParams(ps.params, parsed.values),
    skipped: parsed.skipped.length,
    errors: parsed.errors,
  };
  await nextTick();
  compareDialog.value?.open();
}
function stageFromFile(values: [string, number][]) {
  for (const [name, v] of values) onUpdate(name, v);
  pendingOnly.value = true;
  notice.value = t('params.staged');
}

function saveFile() {
  const v = link.vehicle;
  const header = [
    `Saved by ArduPilot Web GCS, ${new Date().toISOString()}`,
    v ? `${v.firmware} ${versionString(v.version)}, sysid ${v.sysid}` : '',
  ].filter(Boolean).join('\n');
  const blob = new Blob([formatParamFile(ps.params.values(), header)], { type: 'text/plain' });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${v?.firmware ?? 'vehicle'}-${stamp}.param`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- status line ------------------------------------------------------------------
const methodLabel = (m?: string) => (m === 'ftp' ? 'MAVFTP' : 'PARAM_REQUEST_LIST');
const status = computed(() => {
  if (ps.state === 'loading') {
    const { received, total } = ps.progress;
    if (ps.method === 'ftp') return t('params.loadingBytes', { kb: (received / 1024).toFixed(1) });
    return total ? t('params.loadingProgress', { method: methodLabel(ps.method), received, total }) : t('params.loading');
  }
  if (ps.state === 'failed') return t('params.loadFailed', { error: ps.loadError });
  if (ps.state === 'ready') return t('params.loaded', { n: ps.params.size, method: methodLabel(ps.method), s: (ps.loadMs / 1000).toFixed(1) });
  return '';
});
const docsStatus = computed(() => {
  if (ps.metaState === 'loading') return t('params.docsLoading');
  if (ps.metaState === 'ready') return t('params.docs', { label: ps.metaLabel });
  if (ps.metaState === 'failed') return t('params.docsFailed', { error: ps.metaError });
  return '';
});
const progressPct = computed(() => {
  const { received, total } = ps.progress;
  return total ? Math.min(100, (100 * received) / total) : null;
});
const connected = computed(() => link.connection === 'connected' && !!link.vehicle);
</script>

<template>
  <div v-if="!connected && ps.state === 'idle'" class="card empty">{{ $t('params.notConnected') }}</div>
  <div v-else class="params">
    <div class="toolbar">
      <input v-model="query" class="search" type="search" :placeholder="$t('params.search')" :title="$t('params.searchHint')" spellcheck="false" />
      <label class="check"><input v-model="pendingOnly" type="checkbox" /> {{ $t('params.pendingOnly') }}</label>
      <label class="check" :class="{ dim: !ps.hasDefaults }">
        <input v-model="nonDefault" type="checkbox" :disabled="!ps.hasDefaults" /> {{ $t('params.nonDefault') }}
      </label>
      <span class="spacer" />
      <button :disabled="!connected || ps.state === 'loading'" @click="ps.refresh()">{{ $t('params.refresh') }}</button>
      <button :disabled="ps.state !== 'ready'" @click="fileInput?.click()">{{ $t('params.loadFile') }}</button>
      <button :disabled="ps.state !== 'ready'" @click="saveFile">{{ $t('params.saveFile') }}</button>
      <button :disabled="!ps.pending.size || !!ps.writing" @click="ps.pending.clear(); ps.writeErrors.clear()">{{ $t('params.discard') }}</button>
      <button class="primary" :disabled="!ps.pending.size || !!ps.writing || !connected" @click="ps.writePending()">
        {{ ps.writing ? $t('params.writing', ps.writing) : $t('params.write', ps.pending.size) }}
      </button>
      <input ref="fileInput" type="file" accept=".param,.parm,.params,.txt" hidden @change="onFile" />
    </div>

    <div class="status">
      <span>{{ status }}</span>
      <span v-if="docsStatus" class="muted">· {{ docsStatus }}</span>
      <span v-if="notice" class="notice">· {{ notice }}</span>
    </div>
    <div v-if="ps.state === 'loading'" class="bar"><div :style="{ width: progressPct === null ? '30%' : `${progressPct}%` }" :class="{ indeterminate: progressPct === null }" /></div>

    <div v-if="ps.rebootNeeded" class="reboot">
      {{ $t('params.rebootNeeded') }}
      <button class="primary" @click="ps.reboot()">{{ $t('params.reboot') }}</button>
    </div>

    <div class="table card">
      <div class="row head">
        <span>{{ $t('params.colName') }}</span>
        <span>{{ $t('params.colValue') }}</span>
        <span>{{ $t('params.colUnits') }}</span>
        <span>{{ $t('params.colDefault') }}</span>
        <span>{{ $t('params.colDescription') }}</span>
      </div>
      <div ref="scroller" class="scroller" @scroll="scrollTop = ($event.target as HTMLElement).scrollTop">
        <p v-if="ps.state === 'ready' && !rows.length" class="muted pad">{{ $t('params.noMatch') }}</p>
        <div :style="{ height: `${rows.length * rowPx}px` }" class="spacer-box">
          <div
            v-for="(p, i) in visible"
            :key="p.name"
            class="row"
            :class="{
              pending: ps.pending.has(p.name),
              error: ps.writeErrors.has(p.name),
              selected: p.name === selectedName,
            }"
            :style="{ transform: `translateY(${(first + i) * rowPx}px)`, height: `${rowPx}px` }"
            @click="selectedName = p.name"
          >
            <span class="name" :class="{ nondefault: differsFromDefault(p) }">{{ p.name }}</span>
            <span class="value" :title="ps.writeErrors.get(p.name) ?? rangeWarning(p)">
              <ParamValueEditor
                :param="p"
                :meta="ps.meta[p.name]"
                :pending="ps.pending.get(p.name)"
                :class="{ warn: rangeWarning(p) }"
                @update="onUpdate(p.name, $event)"
                @edit-bits="editBits(p.name)"
                @focusin="selectedName = p.name"
              />
            </span>
            <span class="units muted">{{ ps.meta[p.name]?.units }}</span>
            <span class="default muted">{{ p.defaultValue === undefined ? '' : formatParamValue(p.type, p.defaultValue) }}</span>
            <span class="desc" :title="ps.meta[p.name]?.description">{{ ps.meta[p.name]?.displayName }}</span>
          </div>
        </div>
      </div>
    </div>

    <section class="detail card">
      <template v-if="selected">
        <h3>
          <code>{{ selected.name }}</code>
          <span v-if="selectedMeta"> — {{ selectedMeta.displayName }}</span>
          <span v-if="selectedMeta?.rebootRequired" class="tag">{{ $t('params.rebootRequired') }}</span>
          <span v-if="selectedMeta?.readOnly" class="tag">{{ $t('params.readOnly') }}</span>
        </h3>
        <p v-if="selectedMeta">{{ selectedMeta.description }}</p>
        <dl>
          <template v-if="selectedMeta?.range">
            <dt>{{ $t('params.range') }}</dt>
            <dd>{{ selectedMeta.range.low }} … {{ selectedMeta.range.high }} {{ selectedMeta.units }}</dd>
          </template>
          <template v-if="selectedMeta?.increment">
            <dt>{{ $t('params.increment') }}</dt><dd>{{ selectedMeta.increment }}</dd>
          </template>
          <template v-if="selected.defaultValue !== undefined">
            <dt>{{ $t('params.default') }}</dt><dd>{{ formatParamValue(selected.type, selected.defaultValue) }}</dd>
          </template>
          <template v-if="selectedMeta?.bitmask">
            <dt>{{ $t('params.bits') }}</dt>
            <dd>
              <span
                v-for="[bit, label] in selectedMeta.bitmask"
                :key="bit"
                class="chip"
                :class="{ on: Math.floor((ps.pending.get(selected.name) ?? selected.value) / 2 ** bit) % 2 === 1 }"
              >{{ bit }}: {{ label }}</span>
            </dd>
          </template>
          <template v-else-if="selectedMeta?.values">
            <dt>{{ $t('params.values') }}</dt>
            <dd>
              <span v-for="[v, label] in selectedMeta.values" :key="v" class="chip" :class="{ on: v === (ps.pending.get(selected.name) ?? selected.value) }">
                {{ v }}: {{ label }}
              </span>
            </dd>
          </template>
        </dl>
        <p v-if="ps.writeErrors.get(selected.name)" class="err">{{ ps.writeErrors.get(selected.name) }}</p>
      </template>
      <p v-else class="muted">{{ $t('params.selectHint') }}</p>
    </section>

    <BitmaskDialog
      v-if="bitsFor && ps.meta[bitsFor]"
      ref="bitsDialog"
      :name="bitsFor"
      :meta="ps.meta[bitsFor]"
      :value="ps.pending.get(bitsFor) ?? ps.params.get(bitsFor)!.value"
      @done="bitsDone"
    />
    <CompareDialog
      v-if="compare"
      ref="compareDialog"
      v-bind="compare"
      :params="ps.params"
      :meta="ps.meta"
      @stage="stageFromFile"
    />
  </div>
</template>

<style scoped>
.params {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  flex: 1;
  min-height: 0;
}
.empty {
  max-width: 40rem;
  margin: 3rem auto;
}
.toolbar {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
.search {
  /* small basis so the toolbar fits on one line, then grow up to 18rem */
  flex: 100 1 9rem; /* takes free space before the spacer does */
  min-width: 9rem; /* overrides the input's intrinsic ~20ch automatic minimum */
  max-width: 18rem;
}
.check {
  font-size: 0.85rem;
}
.dim {
  opacity: 0.5;
}
.spacer {
  flex: 1;
}
.status {
  font-size: 0.8rem;
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}
.notice {
  color: var(--accent);
}
.bar {
  height: 0.25rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
}
.bar > div {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.bar > .indeterminate {
  animation: slide 1.2s ease-in-out infinite;
}
@keyframes slide {
  from { transform: translateX(-100%); }
  to { transform: translateX(340%); }
}
.reboot {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.5rem 0.75rem;
  border-radius: 0.375rem;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 0.875rem;
}
.table {
  padding: 0;
  flex: 1;
  min-height: 12rem;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.scroller {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.spacer-box {
  position: relative;
}
.row {
  display: grid;
  grid-template-columns: 13rem 12rem 5.5rem 6rem minmax(0, 1fr);
  gap: 0.75rem;
  align-items: center;
  padding: 0 0.75rem;
  font-size: 0.85rem;
  border-bottom: 1px solid var(--border);
}
.scroller .row {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  cursor: default;
}
.head {
  height: 2rem;
  color: var(--muted);
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.row.selected {
  background: var(--accent-bg);
}
.row.pending .name {
  color: var(--accent);
  font-weight: 600;
}
.row.pending .name::after {
  content: ' •';
}
.row.error .name {
  color: var(--error);
}
.name {
  font-family: var(--mono);
  font-size: 0.8rem;
  overflow: hidden;
  text-overflow: ellipsis;
}
.name.nondefault {
  text-decoration: underline dotted var(--muted);
}
.value :deep(.warn) input,
.value :deep(.warn) select,
.value .warn :deep(input),
.value select.warn {
  border-color: var(--warn);
}
.desc,
.units,
.default {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.default {
  font-family: var(--mono);
  font-size: 0.8rem;
}
.pad {
  padding: 1rem;
}
.detail {
  flex: none;
  max-height: 14rem;
  overflow: auto;
  font-size: 0.875rem;
}
.detail h3 {
  margin: 0 0 0.4rem;
  font-size: 0.95rem;
}
.detail p {
  margin: 0 0 0.5rem;
}
.tag {
  margin-left: 0.5rem;
  font-size: 0.7rem;
  padding: 0.1rem 0.4rem;
  border-radius: 0.25rem;
  background: var(--warn-bg);
  color: var(--warn);
  vertical-align: middle;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.3rem 1rem;
  margin: 0;
}
dt {
  color: var(--muted);
}
dd {
  margin: 0;
}
.chip {
  display: inline-block;
  margin: 0 0.3rem 0.3rem 0;
  padding: 0.05rem 0.45rem;
  border: 1px solid var(--border);
  border-radius: 1rem;
  font-size: 0.78rem;
  color: var(--muted);
}
.chip.on {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-bg);
}
.err {
  color: var(--error);
}
@media (max-width: 60rem) {
  .row {
    grid-template-columns: 11rem 10rem minmax(0, 1fr);
  }
  .row > .units,
  .row > .default {
    display: none;
  }
}
</style>
