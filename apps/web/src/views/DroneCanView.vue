<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Health, Mode, formatCanValue, type CanParam, type ParamValue } from '@gcs/dronecan';
import { buildsFor, parseApj, type Catalog } from '@gcs/flasher';
import EditInput from '../components/EditInput.vue';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { useDroneCanStore } from '../stores/dronecan.ts';
import ParamCell from '../components/setup/ParamCell.vue';
import PendingBar from '../components/setup/PendingBar.vue';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
const dc = useDroneCanStore();
const snap = computed(() => dc.snap);
const connected = computed(() => link.connection === 'connected' && !!link.vehicle);

// ---- bus ----
const bus = ref(1);
const startError = ref('');
const starting = ref(false);
async function start() {
  startError.value = '';
  starting.value = true;
  try {
    const r = await link.call('canStart', bus.value);
    if (r !== 0) startError.value = t('can.startRefused');
  } catch (e) {
    startError.value = e instanceof Error ? e.message : String(e);
  } finally {
    starting.value = false;
  }
}
const stop = () => link.call('canStop');
onBeforeUnmount(() => {
  if (snap.value.bus) void stop().catch(() => undefined);
});
/** The autopilot side: CAN_Pn_DRIVER selects a driver, CAN_Dd_PROTOCOL must be DroneCAN (1). */
const portParam = computed(() => `CAN_P${bus.value}_DRIVER`);
const driver = computed(() => ps.params.get(portParam.value)?.value ?? 0);
const protocolParam = computed(() => (driver.value ? `CAN_D${driver.value}_PROTOCOL` : ''));
const setupProblem = computed(() => {
  if (!ps.params.has(portParam.value)) return '';
  if (!driver.value) return t('can.portDisabled', { n: bus.value });
  const proto = ps.params.get(protocolParam.value)?.value;
  if (proto !== undefined && proto !== 1) return t('can.notDroneCan', { d: driver.value });
  return '';
});

// ---- nodes ----
const nodes = computed(() => [...snap.value.nodes].sort((a, b) => a.id - b.id));
const selectedId = ref<number>();
const selected = computed(() => nodes.value.find((n) => n.id === selectedId.value));
const isGcs = (id: number) => id === 127;
const healthName = (h: Health) => Health[h] ?? String(h);
const modeName = (m: Mode) => (Mode[m] ?? String(m)).replace('_', ' ');
const uptime = (s: number) => (s < 120 ? `${s} s` : s < 7200 ? `${Math.floor(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const sw = (n: (typeof nodes.value)[number]) => {
  const v = n.info?.software_version;
  if (!v) return '—';
  return `${v.major}.${v.minor}${v.optional_field_flags & 1 ? ` (${v.vcs_commit.toString(16).padStart(8, '0')})` : ''}`;
};
const hw = (n: (typeof nodes.value)[number]) => (n.info ? `${n.info.hardware_version.major}.${n.info.hardware_version.minor}` : '—');

// ---- parameters of the selected node ----
const params = shallowRef<CanParam[]>([]);
const paramsFor = ref<number>();
const loadingParams = ref(false);
const paramError = ref('');
// shallowRef: values go to the worker by postMessage, and Vue's reactive proxies can't be cloned
const edits = shallowRef(new Map<string, ParamValue>());
const writeNote = ref('');
async function loadParams() {
  if (selectedId.value === undefined) return;
  loadingParams.value = true;
  paramError.value = '';
  writeNote.value = '';
  edits.value = new Map();
  try {
    params.value = await link.call('canFetchParams', selectedId.value);
    paramsFor.value = selectedId.value;
  } catch (e) {
    paramError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loadingParams.value = false;
  }
}
watch(selectedId, () => {
  params.value = [];
  paramsFor.value = undefined;
  tab.value = 'params';
  void loadParams();
});
function edit(p: CanParam, raw: string | boolean) {
  let v: ParamValue | undefined;
  if (p.value.kind === 'int') v = /^-?\d+$/.test(String(raw).trim()) ? { kind: 'int', value: BigInt(String(raw).trim()) } : undefined;
  else if (p.value.kind === 'real') v = Number.isFinite(Number(raw)) && String(raw).trim() !== '' ? { kind: 'real', value: Number(raw) } : undefined;
  else if (p.value.kind === 'bool') v = { kind: 'bool', value: raw ? 1 : 0 };
  else if (p.value.kind === 'string') v = { kind: 'string', value: String(raw) };
  const m = new Map(edits.value);
  if (!v || formatCanValue(v) === formatCanValue(p.value)) m.delete(p.name);
  else m.set(p.name, v);
  edits.value = m;
}
const shown = (p: CanParam) => edits.value.get(p.name) ?? p.value;
const boolOn = (p: CanParam) => {
  const v = shown(p);
  return v.kind === 'bool' && v.value !== 0;
};
const busy = ref(false);
async function writeEdits() {
  if (paramsFor.value === undefined) return;
  busy.value = true;
  const notes: string[] = [];
  for (const [name, v] of edits.value) {
    try {
      const r = await link.call('canSetParam', paramsFor.value, name, v);
      if (formatCanValue(r.value) !== formatCanValue(v)) notes.push(t('can.kept', { name, value: formatCanValue(r.value) }));
      params.value = params.value.map((p) => (p.name === name ? { ...p, value: r.value } : p));
    } catch (e) {
      notes.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  edits.value = new Map();
  writeNote.value = notes.length ? notes.join(' · ') : t('can.written');
  busy.value = false;
}
async function save() {
  if (paramsFor.value === undefined) return;
  busy.value = true;
  try {
    writeNote.value = (await link.call('canSave', paramsFor.value)) ? t('can.saved') : t('can.saveFailed');
  } catch (e) {
    writeNote.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function restart() {
  if (selectedId.value === undefined) return;
  await link.call('canRestart', selectedId.value).catch(() => undefined);
  writeNote.value = t('can.restarted');
}

// ---- firmware update ----
const tab = ref<'params' | 'update'>('params');
const image = shallowRef<Uint8Array>();
const imageName = ref('');
const imageError = ref('');
const progress = computed(() => (selectedId.value !== undefined ? dc.updates.get(selectedId.value) : undefined));
const updating = computed(() => !!progress.value && ['starting', 'transferring', 'restarting'].includes(progress.value.state));
async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  image.value = undefined;
  imageError.value = '';
  imageName.value = file.name;
  try {
    // AP_Periph builds are published as .apj (image inside) and .bin (the raw image)
    if (/\.apj$/i.test(file.name)) {
      const fw = await parseApj(await file.text());
      image.value = fw.image.subarray(0, fw.imageSize);
    } else {
      image.value = new Uint8Array(await file.arrayBuffer());
    }
  } catch (e) {
    imageError.value = e instanceof Error ? e.message : String(e);
  }
}
const updateError = ref('');
async function update() {
  if (selectedId.value === undefined || !image.value) return;
  updateError.value = '';
  try {
    await link.call('canUpdate', selectedId.value, image.value);
  } catch (e) {
    updateError.value = e instanceof Error ? e.message : String(e);
  }
}
// AP_Periph download links from the firmware catalogue
const catalog = shallowRef<Catalog>();
watch(tab, async (tb) => {
  if (tb === 'update' && !catalog.value) catalog.value = (await import('@gcs/flasher/catalog.json')).default as unknown as Catalog;
});
const periphBoards = computed(() => (catalog.value ? Object.entries(catalog.value.platforms).filter(([, p]) => p.fw.AP_Periph).map(([n]) => n) : []));
const periphBoard = ref('');
watch([selected, periphBoards], () => {
  if (periphBoard.value || !selected.value?.info) return;
  // AP_Periph names its node after the board ("org.ardupilot.<board>") on many builds
  const guess = selected.value.info.name.replace(/^org\.ardupilot\./, '').replace(/-BL$/, '').toLowerCase();
  periphBoard.value = periphBoards.value.find((b) => b.toLowerCase() === guess) ?? '';
});
const periphBuild = computed(() => (catalog.value && periphBoard.value ? buildsFor(catalog.value, periphBoard.value, 'AP_Periph')[0] : undefined));
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const levels = ['DEBUG', 'INFO', 'WARNING', 'ERROR'];
</script>

<template>
  <div v-if="!connected" class="card empty">{{ $t('can.notConnected') }}</div>
  <div v-else class="dronecan">
    <section class="card">
      <h2>{{ $t('can.title') }}</h2>
      <div class="controls">
        <label>{{ $t('can.bus') }}
          <select v-model.number="bus" :disabled="!!snap.bus">
            <option :value="1">CAN1</option>
            <option :value="2">CAN2</option>
          </select>
        </label>
        <button v-if="!snap.bus" class="primary" :disabled="starting" @click="start">{{ $t('can.start') }}</button>
        <button v-else @click="stop">{{ $t('can.stop') }}</button>
        <span v-if="snap.bus" class="muted">{{ $t('can.stats', { frames: snap.frames, nodes: nodes.length, crc: snap.crcErrors }) }}</span>
      </div>
      <p v-if="startError" class="err">{{ startError }}</p>
      <p class="muted small">{{ $t('can.intro') }}</p>
      <div v-if="setupProblem" class="setup-problem">
        <p class="warn-text">{{ setupProblem }}</p>
        <div class="fix">
          <label><code>{{ portParam }}</code> <ParamCell :name="portParam" /></label>
          <label v-if="protocolParam"><code>{{ protocolParam }}</code> <ParamCell :name="protocolParam" /></label>
        </div>
        <PendingBar />
      </div>
    </section>

    <section v-if="snap.bus" class="card">
      <h2>{{ $t('can.nodes') }}</h2>
      <p v-if="!nodes.length" class="muted">{{ $t('can.noNodes') }}</p>
      <table v-else class="nodes">
        <thead>
          <tr>
            <th>ID</th><th>{{ $t('can.name') }}</th><th>{{ $t('can.health') }}</th><th>{{ $t('can.mode') }}</th>
            <th>{{ $t('can.uptime') }}</th><th>{{ $t('can.software') }}</th><th>{{ $t('can.hardware') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="n in nodes"
            :key="n.id"
            :class="{ selected: n.id === selectedId, offline: !n.online, gcs: isGcs(n.id) }"
            tabindex="0"
            @click="!isGcs(n.id) && (selectedId = n.id)"
            @keydown.enter="!isGcs(n.id) && (selectedId = n.id)"
          >
            <td class="mono">{{ n.id }}</td>
            <td :class="{ muted: !n.info }">{{ n.info?.name ?? (isGcs(n.id) ? $t('can.thisGcs') : n.infoFailed ? $t('can.noInfo') : '…') }}</td>
            <td :class="`h${n.status.health}`">{{ n.online ? healthName(n.status.health) : $t('can.offline') }}</td>
            <td :class="{ upd: n.status.mode === Mode.SOFTWARE_UPDATE }">{{ modeName(n.status.mode) }}</td>
            <td class="mono">{{ uptime(n.status.uptime_sec) }}</td>
            <td class="mono">{{ sw(n) }}</td>
            <td class="mono">{{ hw(n) }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section v-if="snap.bus && selected" class="card">
      <h2>{{ $t('can.node', { id: selected.id, name: selected.info?.name ?? '' }) }}</h2>
      <div class="tabs" role="tablist">
        <button role="tab" :aria-selected="tab === 'params'" :class="{ active: tab === 'params' }" @click="tab = 'params'">{{ $t('can.parameters') }}</button>
        <button role="tab" :aria-selected="tab === 'update'" :class="{ active: tab === 'update' }" @click="tab = 'update'">{{ $t('can.update') }}</button>
        <span class="spacer" />
        <button :disabled="updating" @click="restart">{{ $t('can.restart') }}</button>
      </div>

      <template v-if="tab === 'params'">
        <div class="ptools">
          <button :disabled="loadingParams" @click="loadParams">{{ loadingParams ? $t('can.loading') : $t('params.refresh') }}</button>
          <button class="primary" :disabled="!edits.size || busy" @click="writeEdits">{{ $t('params.write', edits.size) }}</button>
          <button :disabled="busy || !params.length" @click="save">{{ $t('can.save') }}</button>
          <span class="muted small">{{ writeNote || $t('can.saveHint') }}</span>
        </div>
        <p v-if="paramError" class="err">{{ paramError }}</p>
        <table v-if="params.length" class="params">
          <thead><tr><th>{{ $t('params.colName') }}</th><th>{{ $t('params.colValue') }}</th><th>{{ $t('params.colDefault') }}</th><th>{{ $t('can.range') }}</th></tr></thead>
          <tbody>
            <tr v-for="p in params" :key="p.name" :class="{ pending: edits.has(p.name) }">
              <td class="mono">{{ p.name }}</td>
              <td>
                <input v-if="p.value.kind === 'bool'" type="checkbox" :checked="boolOn(p)" :aria-label="p.name" @change="edit(p, ($event.target as HTMLInputElement).checked)" />
                <EditInput v-else :value="formatCanValue(shown(p))" :aria-label="p.name" :inputmode="p.value.kind === 'string' ? 'text' : 'decimal'" spellcheck="false" @change="edit(p, ($event.target as HTMLInputElement).value)" />
              </td>
              <td class="mono muted">{{ formatCanValue(p.defaultValue) }}</td>
              <td class="mono muted">{{ p.min.kind !== 'empty' || p.max.kind !== 'empty' ? `${formatCanValue(p.min)} … ${formatCanValue(p.max)}` : '' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else-if="!loadingParams && paramsFor !== undefined" class="muted">{{ $t('can.noParams') }}</p>
      </template>

      <template v-else>
        <p class="muted small">{{ $t('can.updateIntro') }}</p>
        <div v-if="catalog" class="periph">
          <label>{{ $t('can.periphBoard') }}
            <input v-model.trim="periphBoard" list="periph-boards" spellcheck="false" :placeholder="$t('can.periphPlaceholder')" />
            <datalist id="periph-boards"><option v-for="b in periphBoards" :key="b" :value="b" /></datalist>
          </label>
          <a v-if="periphBuild" :href="periphBuild.url" target="_blank" rel="noopener" class="link-button">{{ $t('can.download', { v: periphBuild.version }) }}</a>
        </div>
        <label class="file-button">
          {{ $t('can.openImage') }}
          <input type="file" accept=".bin,.apj" hidden @change="onFile" />
        </label>
        <span v-if="image" class="muted"> {{ imageName }} · {{ kb(image.length) }}</span>
        <p v-if="imageError" class="err">{{ imageError }}</p>
        <div>
          <button class="danger" :disabled="!image || updating" @click="update">{{ $t('can.startUpdate') }}</button>
        </div>
        <div v-if="progress" class="progress">
          <div class="bar"><div :style="{ width: `${(progress.served / Math.max(1, progress.size)) * 100}%` }" /></div>
          <span>{{ $t(`can.state.${progress.state}`, { served: kb(progress.served), size: kb(progress.size) }) }}</span>
          <p v-if="progress.state === 'failed'" class="err">{{ progress.error }}</p>
        </div>
        <p v-if="updateError && progress?.state !== 'failed'" class="err">{{ updateError }}</p>
      </template>
    </section>

    <section v-if="snap.bus && snap.logs.length" class="card">
      <h2>{{ $t('can.log') }}</h2>
      <ul class="log">
        <li v-for="(l, i) in snap.logs.slice().reverse()" :key="i" :class="`lv${l.level}`">
          <time>{{ new Date(l.time).toLocaleTimeString() }}</time> <span class="mono">{{ l.node }}</span> {{ levels[l.level] ?? l.level }} <strong>{{ l.source }}</strong> {{ l.text }}
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.empty {
  max-width: 40rem;
  margin: 3rem auto;
}
.dronecan {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  max-width: 70rem;
}
.controls,
.ptools,
.periph {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: center;
}
.controls label,
.periph label {
  display: flex;
  gap: 0.4rem;
  align-items: center;
  font-size: 0.875rem;
}
.small {
  font-size: 0.8rem;
}
.setup-problem {
  margin-top: 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.fix {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}
.fix label {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.85rem;
}
th {
  text-align: left;
  color: var(--muted);
  font-size: 0.72rem;
  text-transform: uppercase;
  font-weight: 500;
  padding: 0.3rem 0.5rem;
}
td {
  padding: 0.35rem 0.5rem;
  border-top: 1px solid var(--border);
}
.nodes tr:not(.gcs) {
  cursor: pointer;
}
.nodes tbody tr:hover:not(.gcs) {
  background: var(--accent-bg);
}
tr.selected {
  background: var(--accent-bg);
}
tr.offline {
  opacity: 0.5;
}
tr.gcs {
  color: var(--muted);
}
.mono {
  font-family: var(--mono);
  font-size: 0.8rem;
}
.h0 { color: var(--ok); }
.h1 { color: var(--warn); }
.h2,
.h3 { color: var(--error); }
.upd {
  color: var(--accent);
  font-weight: 600;
}
.tabs {
  display: flex;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
  align-items: center;
}
.tabs button[role='tab'] {
  background: transparent;
  border-color: transparent;
}
.tabs button.active {
  background: var(--accent-bg);
  color: var(--accent);
}
.spacer {
  flex: 1;
}
.params input:not([type='checkbox']) {
  width: 12rem;
  font-family: var(--mono);
  font-size: 0.8rem;
}
tr.pending td:first-child {
  color: var(--accent);
  font-weight: 600;
}
.file-button,
.link-button {
  display: inline-block;
  font-size: 0.875rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  text-decoration: none;
  cursor: pointer;
  margin: 0.5rem 0;
}
.progress {
  margin-top: 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.bar {
  height: 0.5rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
}
.bar > div {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.log {
  list-style: none;
  padding: 0;
  margin: 0;
  font-size: 0.8rem;
  max-height: 14rem;
  overflow-y: auto;
}
.log time {
  color: var(--muted);
}
.lv2 { color: var(--warn); }
.lv3 { color: var(--error); }
.err { color: var(--error); }
.warn-text { color: var(--warn); }
</style>
