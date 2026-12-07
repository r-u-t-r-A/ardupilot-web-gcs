<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { buildsFor, parseApj, platformsForBoardId, vehicleKeyFor, type Apj, type Catalog } from '@gcs/flasher';
import { isWebSerialSupported } from '@gcs/transport';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useFlasher } from '../firmware/flasher.ts';
import { versionString } from '../format.ts';

const link = useLinkStore();
const ps = useParamsStore();
const settings = useSettingsStore();
const flasher = useFlasher();
const fs = flasher.state;

// ---- catalogue (lazy: ~190 KB gzipped) ----
const catalog = shallowRef<Catalog>();
onMounted(async () => {
  catalog.value = (await import('@gcs/flasher/catalog.json')).default as unknown as Catalog;
});
const platformNames = computed(() => (catalog.value ? Object.keys(catalog.value.platforms) : []));

// ---- detected board (from the connected autopilot) ----
const v = computed(() => link.vehicle);
/**
 * ArduPilot reports the bootloader board id in the upper 16 bits of AUTOPILOT_VERSION.board_version.
 * Remembered after disconnecting (flashing disconnects), so the file can still be checked against it.
 */
const detectedId = ref<number>();
watch(() => (link.connection === 'connected' && v.value?.version ? v.value.version.boardVersion >>> 16 : undefined), (id) => {
  if (id !== undefined) detectedId.value = id;
}, { immediate: true });
const detectedPlatforms = computed(() => (catalog.value && detectedId.value ? platformsForBoardId(catalog.value, detectedId.value) : []));
/** The boot banner names the exact build ("Here4FC 00330039 ..."), which disambiguates shared board ids. */
const bannerPlatform = computed(() => (v.value?.boardName && detectedPlatforms.value.includes(v.value.boardName) ? v.value.boardName : undefined));

const platform = ref('');
const vehicle = ref('');
const release = ref('stable');
watch([catalog, detectedPlatforms, bannerPlatform], () => {
  if (platform.value || !catalog.value) return;
  platform.value = bannerPlatform.value ?? detectedPlatforms.value[0] ?? '';
}, { immediate: true });
const vehicles = computed(() => (catalog.value?.platforms[platform.value] ? Object.keys(catalog.value.platforms[platform.value].fw) : []));
watch(vehicles, (list) => {
  if (list.includes(vehicle.value)) return;
  const isHeli = ps.params.get('FRAME_CLASS')?.value === 6;
  const want = v.value ? vehicleKeyFor(v.value.firmware, isHeli) : undefined;
  vehicle.value = want && list.includes(want) ? want : list.includes('Copter') ? 'Copter' : list[0] ?? '';
});
const builds = computed(() => (catalog.value ? buildsFor(catalog.value, platform.value, vehicle.value) : []));
watch(builds, (b) => {
  if (!b.some((x) => x.release === release.value)) release.value = b[0]?.release ?? '';
});
const build = computed(() => builds.value.find((b) => b.release === release.value));
const releaseLabel = (r: string, version: string) =>
  r === 'stable' ? `Stable (${version})` : r === 'beta' ? `Beta (${version})` : r === 'latest' ? `Latest development (${version})` : `${version}`;

// ---- firmware file ----
const fw = shallowRef<Apj>();
const fileName = ref('');
const fileError = ref('');
async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  fw.value = undefined;
  fileError.value = '';
  fileName.value = file.name;
  if (/\.(hex|bin)$/i.test(file.name)) {
    fileError.value = 'hexDfu';
    return;
  }
  try {
    fw.value = await parseApj(await file.text());
  } catch (e) {
    fileError.value = e instanceof Error ? e.message : String(e);
  }
}
const fwPlatforms = computed(() => (catalog.value && fw.value ? platformsForBoardId(catalog.value, fw.value.boardId) : []));
const boardMismatch = computed(() => !!fw.value && detectedId.value !== undefined && fw.value.boardId !== detectedId.value);

// ---- flashing ----
const serialOk = isWebSerialSupported();
const connected = computed(() => link.connection === 'connected' && !!v.value);
const viaTelemetry = computed(() => {
  // Flashing needs the autopilot's own USB port, not a radio link to it.
  const t = link.currentTransport();
  if (!t || t.kind !== 'serial' || !catalog.value) return false;
  const info = (t as unknown as { port: SerialPort }).port.getInfo();
  const id = `${(info.usbVendorId ?? 0).toString(16).padStart(4, '0')}:${(info.usbProductId ?? 0).toString(16).padStart(4, '0')}`;
  const known = new Set(Object.values(catalog.value.platforms).flatMap((p) => p.usb));
  return info.usbVendorId !== undefined && !known.has(id);
});
const method = ref<'serial' | 'websocket'>(serialOk ? 'serial' : 'websocket');
const wsUrl = ref(settings.wsUrl);
const dialog = ref<HTMLDialogElement>();
const busy = computed(() => fs.phase === 'rebooting' || fs.phase === 'flashing' || fs.phase === 'need-port');

function askFlash() {
  dialog.value?.showModal();
}
async function startFlash() {
  dialog.value?.close();
  if (!fw.value) return;
  if (connected.value) return flasher.flash(fw.value);
  if (method.value === 'websocket') return flasher.flash(fw.value, { kind: 'websocket', url: wsUrl.value });
  try {
    const port = await navigator.serial.requestPort({ filters: [] });
    await flasher.flash(fw.value, { kind: 'serial', port });
  } catch {
    /* chooser dismissed */
  }
}
async function pickBootloaderPort() {
  try {
    flasher.providePort(await navigator.serial.requestPort({ filters: [] }));
  } catch {
    /* dismissed: keep waiting */
  }
}
const STEPS = ['identify', 'erase', 'program', 'verify', 'reboot'] as const;
const stepState = (s: (typeof STEPS)[number]) => {
  if (!fs.step) return '';
  const order = ['sync', 'identify', 'erase', 'program', 'verify', 'reboot', 'done'];
  const cur = order.indexOf(fs.step);
  const me = order.indexOf(s);
  if (fs.phase === 'failed' && cur === me) return 'failed';
  return cur > me || fs.phase === 'done' ? 'done' : cur === me ? 'active' : '';
};
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
</script>

<template>
  <div class="firmware">
    <section class="card">
      <h2>{{ $t('fw.choose') }}</h2>
      <p v-if="connected" class="detected">
        <template v-if="detectedId !== undefined">
          {{ $t('fw.detected', { id: detectedId, current: versionString(v?.version) }) }}
          <strong v-if="detectedPlatforms.length">{{ detectedPlatforms.join(', ') }}</strong>
          <span v-else class="warn-text">{{ $t('fw.unknownBoard') }}</span>
        </template>
        <template v-else>{{ $t('fw.noVersion') }}</template>
      </p>
      <p v-else class="muted">{{ $t('fw.notConnected') }}</p>
      <div v-if="catalog" class="pickers">
        <label>
          {{ $t('fw.board') }}
          <input v-model.trim="platform" list="fw-platforms" spellcheck="false" :placeholder="$t('fw.boardPlaceholder')" />
          <datalist id="fw-platforms"><option v-for="p in platformNames" :key="p" :value="p" /></datalist>
        </label>
        <label>
          {{ $t('fw.vehicle') }}
          <select v-model="vehicle" :disabled="!vehicles.length">
            <option v-for="x in vehicles" :key="x" :value="x">{{ $t(`fw.vehicles.${x}`, x) }}</option>
          </select>
        </label>
        <label>
          {{ $t('fw.release') }}
          <select v-model="release" :disabled="!builds.length">
            <option v-for="b in builds" :key="b.release" :value="b.release">{{ releaseLabel(b.release, b.version) }}</option>
          </select>
        </label>
      </div>
      <p v-else class="muted">{{ $t('fw.loadingCatalog') }}</p>
      <div v-if="build" class="download">
        <a :href="build.url" class="button primary" target="_blank" rel="noopener" download>{{ $t('fw.download', { file: build.url.split('/').pop(), size: kb(build.imageSize) }) }}</a>
        <code class="url">{{ build.url }}</code>
        <p class="muted small">{{ $t('fw.whyDownload') }}</p>
      </div>
      <p v-else-if="catalog && platform && !catalog.platforms[platform]" class="warn-text">{{ $t('fw.noSuchBoard') }}</p>
      <p v-if="catalog" class="muted small">{{ $t('fw.catalogDate', { date: catalog.generated }) }}</p>
    </section>

    <section class="card">
      <h2>{{ $t('fw.file') }}</h2>
      <label class="button file-button">
        {{ $t('fw.openFile') }}
        <input type="file" accept=".apj,.hex,.bin" hidden @change="onFile" />
      </label>
      <p v-if="fileError === 'hexDfu'" class="warn-text">{{ $t('fw.hexDfu') }}</p>
      <p v-else-if="fileError" class="err">{{ fileError }}</p>
      <dl v-if="fw" class="summary">
        <dt>{{ $t('fw.fileName') }}</dt><dd>{{ fileName }}</dd>
        <dt>{{ $t('fw.forBoard') }}</dt>
        <dd>{{ fw.summary || fwPlatforms.join(', ') }} (id {{ fw.boardId }})
          <span v-if="detectedId !== undefined" :class="boardMismatch ? 'err' : 'ok-text'">{{ boardMismatch ? $t('fw.mismatch') : $t('fw.match') }}</span>
        </dd>
        <dt>{{ $t('fw.gitVersion') }}</dt><dd><code>{{ fw.gitIdentity || '—' }}</code></dd>
        <dt>{{ $t('fw.size') }}</dt><dd>{{ kb(fw.imageSize) }}</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('fw.flash') }}</h2>
      <p v-if="viaTelemetry" class="err">{{ $t('fw.telemetryLink') }}</p>
      <template v-if="!connected">
        <div class="method">
          <label v-if="serialOk"><input v-model="method" type="radio" value="serial" /> {{ $t('fw.viaUsb') }}</label>
          <label><input v-model="method" type="radio" value="websocket" /> {{ $t('fw.viaBridge') }}</label>
          <input v-if="method === 'websocket'" v-model.trim="wsUrl" class="ws" spellcheck="false" />
        </div>
        <p class="muted small">{{ method === 'serial' ? $t('fw.usbHint') : $t('fw.bridgeHint') }}</p>
      </template>
      <p v-else class="muted small">{{ $t('fw.connectedHint') }}</p>
      <button class="danger" :disabled="!fw || busy || boardMismatch || viaTelemetry || !!v?.armed" @click="askFlash">{{ $t('fw.flashButton') }}</button>

      <div v-if="fs.phase !== 'idle'" class="progress">
        <ol class="steps">
          <li :class="fs.phase === 'rebooting' ? 'active' : fs.step ? 'done' : ''">{{ $t('fw.step.reboot') }}</li>
          <li v-for="s in STEPS" :key="s" :class="stepState(s)">
            {{ $t(`fw.step.${s === 'reboot' ? 'reboot2' : s}`) }}<template v-if="s === 'program' && fs.step === 'program' && fs.fraction !== undefined"> {{ Math.round(fs.fraction * 100) }}%</template>
          </li>
        </ol>
        <div v-if="fs.step === 'program'" class="bar"><div :style="{ width: `${(fs.fraction ?? 0) * 100}%` }" /></div>
        <div v-if="fs.phase === 'need-port'" class="need-port">
          {{ $t('fw.needPort') }}
          <button class="primary" @click="pickBootloaderPort">{{ $t('fw.selectPort') }}</button>
        </div>
        <p v-if="fs.phase === 'done'" class="ok-text">
          {{ $t('fw.done') }}
          <button class="primary" @click="flasher.reconnect()">{{ $t('fw.reconnect') }}</button>
        </p>
        <p v-if="fs.phase === 'failed'" class="err">
          {{ fs.error }}
          <template v-if="fs.erased"><br />{{ $t('fw.erasedWarning') }}</template>
        </p>
        <ul class="log"><li v-for="(l, i) in fs.log" :key="i">{{ l }}</li></ul>
      </div>
    </section>

    <dialog ref="dialog" class="card">
      <h2>{{ $t('fw.confirmTitle') }}</h2>
      <p>{{ $t('fw.confirmText', { name: fw?.summary || '', git: fw?.gitIdentity || '' }) }}</p>
      <ul>
        <li>{{ $t('fw.confirm1') }}</li>
        <li>{{ $t('fw.confirm2') }}</li>
      </ul>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="danger" @click="startFlash">{{ $t('fw.flashButton') }}</button>
      </footer>
    </dialog>
  </div>
</template>

<style scoped>
.firmware {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  max-width: 60rem;
}
.pickers {
  display: grid;
  grid-template-columns: 2fr 1fr 1.4fr;
  gap: 0.75rem;
  margin: 0.75rem 0;
}
.pickers label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.8rem;
  color: var(--muted);
}
.download {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}
.url {
  font-size: 0.75rem;
  color: var(--muted);
  word-break: break-all;
}
.button {
  display: inline-block;
  font-size: 0.875rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  text-decoration: none;
  cursor: pointer;
}
.button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  font-weight: 600;
}
.small {
  font-size: 0.8rem;
  margin: 0.4rem 0 0;
}
.summary {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.3rem 1rem;
  margin: 0.75rem 0 0;
}
.summary dt {
  color: var(--muted);
}
.summary dd {
  margin: 0;
}
.method {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  align-items: center;
}
.method label {
  display: flex;
  gap: 0.35rem;
  align-items: center;
}
.ws {
  width: 14rem;
}
.progress {
  margin-top: 1rem;
}
.steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  list-style: none;
  padding: 0;
  margin: 0 0 0.75rem;
}
.steps li {
  padding: 0.25rem 0.6rem;
  border-radius: 1rem;
  border: 1px solid var(--border);
  font-size: 0.8rem;
  color: var(--muted);
}
.steps li.active {
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
.steps li.done {
  border-color: var(--ok);
  color: var(--ok);
}
.steps li.failed {
  border-color: var(--error);
  color: var(--error);
}
.bar {
  height: 0.5rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
  margin-bottom: 0.75rem;
}
.bar > div {
  height: 100%;
  background: var(--accent);
}
.need-port {
  display: flex;
  gap: 1rem;
  align-items: center;
  padding: 0.6rem 0.8rem;
  border-radius: 0.375rem;
  background: var(--warn-bg);
  color: var(--warn);
}
.log {
  font-family: var(--mono);
  font-size: 0.78rem;
  color: var(--muted);
  padding-left: 1.2rem;
}
.ok-text {
  color: var(--ok);
}
.warn-text {
  color: var(--warn);
}
.err {
  color: var(--error);
}
dialog {
  color: var(--text);
  width: min(32rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
@media (max-width: 50rem) {
  .pickers {
    grid-template-columns: 1fr;
  }
}
</style>
