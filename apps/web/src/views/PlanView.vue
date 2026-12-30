<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ALT_FRAMES, commandLabels, commandList, commandName, hasLocation } from '@gcs/mission';
import { useLinkStore } from '../stores/link.ts';
import EditInput from '../components/EditInput.vue';
import { useMissionStore } from '../stores/mission.ts';
import PlanMap from '../components/plan/PlanMap.vue';

const { t } = useI18n();
const link = useLinkStore();
const ms = useMissionStore();
const connected = computed(() => link.connection === 'connected' && !!link.vehicle);
const commands = computed(() => commandList(ms.firmware).sort((a, b) => a[1].localeCompare(b[1])));
const mapRef = ref<InstanceType<typeof PlanMap>>();
const message = ref<{ ok: boolean; text: string }>();
const busy = computed(() => !!ms.progress);

/** Column headers follow the selected item's command, as in Mission Planner. */
const DEFAULT_HEAD = ['P1', 'P2', 'P3', 'P4'];
const headers = computed(() => {
  const sel = ms.selected !== null ? ms.items[ms.selected] : undefined;
  const l = sel ? commandLabels(ms.firmware, sel.command) : undefined;
  return DEFAULT_HEAD.map((d, i) => l?.[i] || d);
});
const labelsFor = (cmd: number) => commandLabels(ms.firmware, cmd) ?? [];

async function read() {
  if (ms.dirty && ms.items.length && !confirm(t('plan.discardEdits'))) return;
  message.value = undefined;
  try {
    await ms.read();
    message.value = { ok: true, text: t('plan.readDone', { n: ms.items.length }) };
    mapRef.value?.zoomToMission();
  } catch (e) {
    message.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}
async function write() {
  message.value = undefined;
  try {
    await ms.write();
    message.value = { ok: true, text: t('plan.writeDone', { n: ms.items.length }) };
  } catch (e) {
    message.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}
async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    ms.loadFile(file.name, await file.text());
    message.value = { ok: true, text: t('plan.loaded', { n: ms.items.length, file: file.name }) };
    mapRef.value?.zoomToMission();
  } catch (e) {
    message.value = { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}
function save() {
  const blob = new Blob([ms.fileText()], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mission-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.waypoints`;
  a.click();
  URL.revokeObjectURL(a.href);
}
/** Coordinates to 7 decimals (~1 cm), as Mission Planner's grid shows them. */
const ll = (v: number) => (v === 0 ? 0 : Number(v.toFixed(7)));
const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`);
const num = (ev: Event) => Number((ev.target as HTMLInputElement).value);
function setField(i: number, key: 'param1' | 'param2' | 'param3' | 'param4' | 'x' | 'y' | 'z', ev: Event) {
  const v = num(ev);
  if (!Number.isFinite(v)) return;
  ms.items[i][key] = v;
  ms.changed();
}
function onKey(ev: KeyboardEvent) {
  if (ev.key === 'Delete' && ms.selected !== null && !(ev.target instanceof HTMLInputElement) && !(ev.target instanceof HTMLSelectElement)) ms.remove(ms.selected);
}
</script>

<template>
  <div class="plan" tabindex="-1" @keydown="onKey">
    <PlanMap ref="mapRef" class="map" />
    <section class="card mission">
      <div class="toolbar">
        <button :disabled="!connected || busy" @click="read">{{ $t('plan.read') }}</button>
        <button class="primary" :disabled="!connected || busy || !ms.items.length" @click="write">{{ $t('plan.write') }}</button>
        <label class="button">{{ $t('plan.open') }}<input type="file" accept=".waypoints,.txt,.plan" hidden @change="onFile" /></label>
        <button :disabled="!ms.items.length" @click="save">{{ $t('plan.save') }}</button>
        <button :disabled="!ms.items.length" @click="ms.clear()">{{ $t('plan.clear') }}</button>
        <span class="sep" />
        <label>{{ $t('plan.defaultAlt') }} <input v-model.number="ms.defaultAlt" type="number" class="alt" /> m</label>
        <select v-model.number="ms.defaultFrame" :aria-label="$t('plan.frame')">
          <option v-for="f in ALT_FRAMES" :key="f.frame" :value="f.frame">{{ $t(`plan.frames.${f.key}`) }}</option>
        </select>
        <button :disabled="!ms.items.length" @click="ms.setAllAlt(ms.defaultAlt)">{{ $t('plan.setAllAlt') }}</button>
        <select :aria-label="$t('plan.insert')" @change="ms.insertCommand(Number(($event.target as HTMLSelectElement).value)); ($event.target as HTMLSelectElement).value = ''">
          <option value="">{{ $t('plan.insert') }}</option>
          <option v-for="[id, name] in commands" :key="id" :value="id">{{ name }}</option>
        </select>
        <span class="spacer" />
        <span class="stats">{{ $t('plan.stats', { n: ms.items.length, dist: fmtDist(ms.totalDistance) }) }}</span>
      </div>
      <div class="status">
        <span v-if="ms.progress">{{ $t(ms.progress.dir === 'up' ? 'plan.writing' : 'plan.reading', ms.progress) }}</span>
        <span v-else-if="message" :class="message.ok ? 'ok' : 'err'">{{ message.text }}</span>
        <span v-else-if="ms.dirty && ms.items.length" class="muted">{{ $t('plan.unsaved') }}</span>
        <span v-if="!ms.home" class="warn">{{ $t('plan.noHome') }}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th><th>{{ $t('plan.command') }}</th>
              <th v-for="(h, i) in headers" :key="i">{{ h }}</th>
              <th>{{ $t('plan.lat') }}</th><th>{{ $t('plan.lon') }}</th><th>{{ $t('plan.alt') }}</th><th>{{ $t('plan.frame') }}</th>
              <th>{{ $t('plan.dist') }}</th><th>{{ $t('plan.bearing') }}</th><th />
            </tr>
          </thead>
          <tbody>
            <tr v-if="!ms.items.length"><td colspan="15" class="muted empty">{{ $t('plan.empty') }}</td></tr>
            <tr v-for="(it, i) in ms.items" :key="i" :class="{ selected: ms.selected === i }" @click="ms.selected = i">
              <td class="n">{{ i + 1 }}</td>
              <td>
                <select class="cmd" :value="it.command" :aria-label="`${$t('plan.command')} ${i + 1}`" @change="it.command = Number(($event.target as HTMLSelectElement).value); ms.changed()">
                  <option v-if="!commands.some(([c]) => c === it.command)" :value="it.command">{{ commandName(it.command) }}</option>
                  <option v-for="[id, name] in commands" :key="id" :value="id">{{ name }}</option>
                </select>
              </td>
              <td v-for="(k, j) in (['param1', 'param2', 'param3', 'param4'] as const)" :key="k">
                <EditInput :value="it[k]" :title="labelsFor(it.command)[j] || `P${j + 1}`" :placeholder="labelsFor(it.command)[j]" :aria-label="`${labelsFor(it.command)[j] || `P${j + 1}`} ${i + 1}`" inputmode="decimal" @change="setField(i, k, $event)" />
              </td>
              <td><EditInput :value="ll(it.x)" class="ll" :disabled="!hasLocation(ms.firmware, it.command)" :aria-label="`${$t('plan.lat')} ${i + 1}`" @change="setField(i, 'x', $event)" /></td>
              <td><EditInput :value="ll(it.y)" class="ll" :disabled="!hasLocation(ms.firmware, it.command)" :aria-label="`${$t('plan.lon')} ${i + 1}`" @change="setField(i, 'y', $event)" /></td>
              <td><EditInput :value="it.z" class="altc" :aria-label="`${$t('plan.alt')} ${i + 1}`" @change="setField(i, 'z', $event)" /></td>
              <td>
                <select class="frm" :value="it.frame" :aria-label="`${$t('plan.frame')} ${i + 1}`" @change="it.frame = Number(($event.target as HTMLSelectElement).value); ms.changed()">
                  <option v-for="f in ALT_FRAMES" :key="f.frame" :value="f.frame">{{ $t(`plan.frames.${f.key}`) }}</option>
                  <option v-if="!ALT_FRAMES.some((f) => f.frame === it.frame)" :value="it.frame">{{ it.frame }}</option>
                </select>
              </td>
              <td class="mono">{{ ms.legs[i] ? fmtDist(ms.legs[i]!.dist) : '' }}</td>
              <td class="mono">{{ ms.legs[i] ? `${ms.legs[i]!.bearing.toFixed(0)}°` : '' }}</td>
              <td class="actions">
                <button :title="$t('plan.up')" :aria-label="`${$t('plan.up')} ${i + 1}`" @click.stop="ms.shift(i, -1)">↑</button>
                <button :title="$t('plan.down')" :aria-label="`${$t('plan.down')} ${i + 1}`" @click.stop="ms.shift(i, 1)">↓</button>
                <button class="del" :title="$t('plan.delete')" :aria-label="`${$t('plan.delete')} ${i + 1}`" @click.stop="ms.remove(i)">✕</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.plan {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  flex: 1;
  min-height: 0;
  outline: none;
}
.map {
  flex: 1;
}
.mission {
  flex: none;
  height: 19rem;
  display: flex;
  flex-direction: column;
  padding: 0.6rem 0.75rem;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
  font-size: 0.85rem;
}
.toolbar label {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}
.button {
  display: inline-block;
  font-size: 0.875rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--border);
  background: var(--card);
  cursor: pointer;
}
.alt {
  width: 4.5rem;
}
.sep {
  width: 1px;
  height: 1.4rem;
  background: var(--border);
}
.spacer {
  flex: 1;
}
.stats {
  color: var(--muted);
}
.status {
  display: flex;
  gap: 1rem;
  font-size: 0.8rem;
  min-height: 1.3rem;
  margin: 0.3rem 0;
}
.ok { color: var(--ok); }
.err { color: var(--error); }
.warn { color: var(--warn); }
.table-wrap {
  flex: 1;
  overflow: auto;
  min-height: 0;
}
table {
  border-collapse: collapse;
  font-size: 0.8rem;
  width: 100%;
}
th {
  position: sticky;
  top: 0;
  background: var(--card);
  text-align: left;
  color: var(--muted);
  font-weight: 500;
  font-size: 0.7rem;
  text-transform: uppercase;
  padding: 0.25rem 0.3rem;
  white-space: nowrap;
}
td {
  padding: 0.15rem 0.3rem;
  border-top: 1px solid var(--border);
}
tr.selected {
  background: var(--accent-bg);
}
td input {
  width: 4.2rem;
  padding: 0.15rem 0.3rem;
  font-family: var(--mono);
  font-size: 0.78rem;
}
td input.ll {
  width: 6.9rem;
}
td input.altc {
  width: 3.8rem;
}
td select {
  font-size: 0.78rem;
  padding: 0.15rem 0.3rem;
}
td select.cmd {
  width: 10.5rem;
}
td select.frm {
  width: 6.5rem;
}
.n,
.mono {
  font-family: var(--mono);
  white-space: nowrap;
}
.actions {
  white-space: nowrap;
}
.actions button {
  padding: 0.05rem 0.4rem;
  font-size: 0.75rem;
}
.actions .del {
  color: var(--error);
}
.empty {
  padding: 1rem;
  text-align: center;
}
</style>
