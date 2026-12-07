<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { buildsFor, chipNameById, findAppDescriptor, parseApj, parseIntelHex, planEspImages, platformsForBoardId, STM32_DFU, vehicleKeyFor, type Apj, type AppDescriptor, type Catalog, type EspImage, type Segment } from '@gcs/flasher';
import { isWebSerialSupported } from '@gcs/transport';
import { useLinkStore } from '../stores/link.ts';
import { useParamsStore } from '../stores/params.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useFlasher } from '../firmware/flasher.ts';
import { isWebUsbSupported, useDfuFlasher } from '../firmware/dfu.ts';
import { useEspFlasher } from '../firmware/esp.ts';
import { useI18n } from 'vue-i18n';
import { versionString } from '../format.ts';

const link = useLinkStore();
const ps = useParamsStore();
const settings = useSettingsStore();
const flasher = useFlasher();
const fs = flasher.state;
const dfu = useDfuFlasher();
const ds = dfu.state;
const esp = useEspFlasher();
const es = esp.state;
const { t } = useI18n();

/**
 * apj: ArduPilot's own bootloader over serial (normal updates).
 * dfu: STM32 ROM bootloader over WebUSB, "_with_bl.hex" (first install / recovery).
 * esp: ESP32 ROM loader over serial, .bin images.
 */
type Mode = 'apj' | 'dfu' | 'esp';
const mode = ref<Mode>('apj');
const MODES: Mode[] = ['apj', 'dfu', 'esp'];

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

// ---- firmware file(s) ----
const fw = shallowRef<Apj>();
const hex = shallowRef<{ segments: Segment[]; desc?: AppDescriptor }>();
const espImages = ref<EspImage[]>([]);
const espChipHint = ref<string>();
const fileName = ref('');
const fileError = ref('');
const accept = computed(() => ({ apj: '.apj', dfu: '.hex', esp: '.bin,.json' })[mode.value]);
function setMode(m: Mode) {
  if (m === mode.value) return;
  mode.value = m;
  fw.value = undefined;
  hex.value = undefined;
  espImages.value = [];
  fileName.value = '';
  fileError.value = '';
}
/** The file type picks the method: .apj -> bootloader, .hex -> DFU, .bin (+ flasher_args.json) -> ESP32. */
async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (!files.length) return;
  fw.value = undefined;
  hex.value = undefined;
  espImages.value = [];
  espChipHint.value = undefined;
  fileError.value = '';
  fileName.value = files.map((f) => f.name).join(', ');
  const ext = (n: string) => n.toLowerCase().split('.').pop() ?? '';
  try {
    if (files.length === 1 && ext(files[0].name) === 'apj') {
      mode.value = 'apj';
      fw.value = await parseApj(await files[0].text());
    } else if (files.length === 1 && ext(files[0].name) === 'hex') {
      mode.value = 'dfu';
      const segments = parseIntelHex(await files[0].text());
      if (!segments.length) throw new Error(t('fw.dfu.empty'));
      hex.value = { segments, desc: findAppDescriptor(segments) };
    } else if (files.every((f) => ['bin', 'json'].includes(ext(f.name)))) {
      mode.value = 'esp';
      const plan = planEspImages(await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
      if (!plan.images.length) throw new Error(t('fw.esp.noImages'));
      espImages.value = plan.images;
      espChipHint.value = plan.chip;
    } else {
      fileError.value = t('fw.mixedFiles');
    }
  } catch (e) {
    fileError.value = e instanceof Error ? e.message : String(e);
  }
}
// DFU: the image must start with the bootloader at the start of flash, and be for this board
const DFU_BASE = 0x08000000;
const hexNoBootloader = computed(() => !!hex.value && hex.value.segments[0]?.address !== DFU_BASE);
const hexPlatforms = computed(() => (catalog.value && hex.value?.desc ? platformsForBoardId(catalog.value, hex.value.desc.boardId) : []));
const hexMismatch = computed(() => !!hex.value?.desc && detectedId.value !== undefined && hex.value.desc.boardId !== detectedId.value);
const hexSize = computed(() => hex.value?.segments.reduce((n, s) => n + s.data.length, 0) ?? 0);
const hexEnd = computed(() => (hex.value?.segments.length ? hex.value.segments.at(-1)!.address + hex.value.segments.at(-1)!.data.length : 0));
// ESP32: offsets are editable (hex)
const hexStr = (n?: number) => (n === undefined ? '' : `0x${n.toString(16)}`);
function setOffset(i: number, text: string) {
  const n = parseInt(text.trim(), 16);
  espImages.value[i].offset = text.trim() === '' || Number.isNaN(n) ? undefined : n;
}
const espRoleOk = (img: EspImage) => img.offset !== undefined || img.role === 'bootloader';
const espReady = computed(() => espImages.value.length > 0 && espImages.value.every(espRoleOk));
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
const usbOk = isWebUsbSupported();
const method = ref<'serial' | 'websocket'>(serialOk ? 'serial' : 'websocket');
const wsUrl = ref(settings.wsUrl);
const dialog = ref<HTMLDialogElement>();
const busy = computed(() => ['rebooting', 'flashing', 'need-port'].includes(fs.phase) || ['rebooting', 'flashing', 'need-device'].includes(ds.phase) || es.phase === 'flashing');
const canFlash = computed(() => {
  if (busy.value || v.value?.armed) return false;
  if (mode.value === 'apj') return !!fw.value && !boardMismatch.value && !viaTelemetry.value;
  if (mode.value === 'dfu') return !!hex.value && !hexNoBootloader.value && !hexMismatch.value && usbOk && !viaTelemetry.value;
  return espReady.value;
});

function askFlash() {
  dialog.value?.showModal();
}
async function startFlash() {
  dialog.value?.close();
  if (mode.value === 'dfu') {
    if (!hex.value) return;
    if (connected.value) return dfu.flash(hex.value.segments);
    try {
      const device = await navigator.usb.requestDevice({ filters: [STM32_DFU] });
      return dfu.flash(hex.value.segments, device);
    } catch {
      return; /* chooser dismissed */
    }
  }
  if (mode.value === 'esp') {
    const images = espImages.value.map((i) => ({ ...i }));
    if (connected.value) return esp.flash(images, undefined);
    if (method.value === 'websocket') return esp.flash(images, { kind: 'websocket', url: wsUrl.value });
    try {
      return esp.flash(images, { kind: 'serial', port: await navigator.serial.requestPort({ filters: [] }) });
    } catch {
      return; /* chooser dismissed */
    }
  }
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
/** One progress model for the three flashers: steps with states, a bar, the log. */
interface Progress {
  phase: string;
  steps: { key: string; label: string; state: string }[];
  bar?: number;
  log: string[];
  error?: string;
  erased: boolean;
}
function steps(keys: string[], cur: string | undefined, done: boolean, failed: boolean) {
  const i = cur ? keys.indexOf(cur) : -1;
  return keys.map((key, j) => ({ key, label: t(`fw.step.${key}`), state: done ? 'done' : j < i ? 'done' : j === i ? (failed ? 'failed' : 'active') : '' }));
}
const progress = computed<Progress | undefined>(() => {
  if (mode.value === 'dfu') {
    if (ds.phase === 'idle') return undefined;
    const cur = ds.phase === 'rebooting' || ds.phase === 'need-device' ? 'enter' : ds.step === 'leave' ? 'start' : ds.step;
    const bar = ds.step === 'erase' || ds.step === 'write' || ds.step === 'verify' ? ds.fraction : undefined;
    return { phase: ds.phase, steps: steps(['enter', 'erase', 'write', 'verify', 'start'], cur, ds.phase === 'done', ds.phase === 'failed'), bar, log: ds.log, error: ds.error, erased: ds.erased };
  }
  if (mode.value === 'esp') {
    if (es.phase === 'idle') return undefined;
    const s = steps(['connect', 'erase', 'write', 'verify', 'reset'], es.step === 'done' ? 'reset' : es.step, es.phase === 'done', es.phase === 'failed');
    if (es.images > 1 && es.image) s[2].label += ` ${es.image}/${es.images}`;
    const bar = es.step === 'write' ? es.fraction : undefined;
    return { phase: es.phase, steps: s, bar, log: es.log, error: es.error, erased: es.erased };
  }
  if (fs.phase === 'idle') return undefined;
  const map: Record<string, string> = { sync: 'identify', reboot: 'reboot2' };
  const cur = fs.phase === 'rebooting' || fs.phase === 'need-port' ? 'reboot' : fs.step ? map[fs.step] ?? fs.step : undefined;
  const s = steps(['reboot', 'identify', 'erase', 'program', 'verify', 'reboot2'], cur === 'done' ? 'reboot2' : cur, fs.phase === 'done', fs.phase === 'failed');
  const prog = s.find((x) => x.key === 'program')!;
  if (fs.step === 'program' && fs.fraction !== undefined) prog.label += ` ${Math.round(fs.fraction * 100)}%`;
  return { phase: fs.phase, steps: s, bar: fs.step === 'program' ? fs.fraction ?? 0 : undefined, log: fs.log, error: fs.error, erased: fs.erased };
});
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
const UDEV_RULE = `# /etc/udev/rules.d/50-stm32-dfu.rules
SUBSYSTEM=="usb", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="df11", TAG+="uaccess"`;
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
      <div v-if="catalog && mode !== 'esp'" class="pickers">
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
      <p v-else-if="!catalog" class="muted">{{ $t('fw.loadingCatalog') }}</p>
      <template v-if="mode !== 'esp'">
      <div v-if="build && mode === 'dfu' && !build.hexUrl" class="warn-text">{{ $t('fw.noHex') }}</div>
      <div v-else-if="build" class="download">
        <a :href="mode === 'dfu' ? build.hexUrl : build.url" class="button primary" target="_blank" rel="noopener" download>{{ $t('fw.download', { file: (mode === 'dfu' ? build.hexUrl! : build.url).split('/').pop(), size: kb(build.imageSize) }) }}</a>
        <code class="url">{{ mode === 'dfu' ? build.hexUrl : build.url }}</code>
        <p class="muted small">{{ $t('fw.whyDownload') }}</p>
      </div>
      <p v-else-if="catalog && platform && !catalog.platforms[platform]" class="warn-text">{{ $t('fw.noSuchBoard') }}</p>
      <p v-if="catalog" class="muted small">{{ $t('fw.catalogDate', { date: catalog.generated }) }}</p>
      </template>
      <p v-if="mode === 'esp'" class="note">{{ $t('fw.esp.noBuilds') }}</p>
    </section>

    <section class="card">
      <h2>{{ $t('fw.file') }}</h2>
      <div class="modes" role="tablist">
        <button v-for="m in MODES" :key="m" role="tab" :aria-selected="mode === m" :class="{ active: mode === m }" :disabled="busy" @click="setMode(m)">{{ $t(`fw.mode.${m}`) }}</button>
      </div>
      <p class="muted small">{{ $t(`fw.modeHint.${mode}`) }}</p>
      <label class="button file-button">
        {{ $t(`fw.open.${mode}`) }}
        <input type="file" :accept="accept" :multiple="mode === 'esp'" hidden @change="onFile" />
      </label>
      <p v-if="fileError" class="err">{{ fileError }}</p>
      <dl v-if="hex" class="summary">
        <dt>{{ $t('fw.fileName') }}</dt><dd>{{ fileName }}</dd>
        <dt>{{ $t('fw.forBoard') }}</dt>
        <dd v-if="hex.desc">{{ hexPlatforms.join(', ') || '?' }} (id {{ hex.desc.boardId }})
          <span v-if="detectedId !== undefined" :class="hexMismatch ? 'err' : 'ok-text'">{{ hexMismatch ? $t('fw.mismatch') : $t('fw.match') }}</span>
        </dd>
        <dd v-else class="warn-text">{{ $t('fw.dfu.noDescriptor') }}</dd>
        <dt>{{ $t('fw.dfu.range') }}</dt><dd><code>{{ hexStr(hex.segments[0]?.address) }} – {{ hexStr(hexEnd) }}</code></dd>
        <dt>{{ $t('fw.size') }}</dt><dd>{{ kb(hexSize) }}</dd>
      </dl>
      <p v-if="hexNoBootloader" class="err">{{ $t('fw.dfu.noBootloader', { at: hexStr(hex?.segments[0]?.address) }) }}</p>
      <table v-if="espImages.length" class="esp-images">
        <thead><tr><th>{{ $t('fw.fileName') }}</th><th>{{ $t('fw.esp.role') }}</th><th>{{ $t('fw.esp.offset') }}</th><th>{{ $t('fw.size') }}</th><th>{{ $t('fw.esp.chip') }}</th></tr></thead>
        <tbody>
          <tr v-for="(img, i) in espImages" :key="img.name">
            <td><code>{{ img.name }}</code></td>
            <td>{{ $t(`fw.esp.roles.${img.role}`) }}</td>
            <td>
              <input :value="hexStr(img.offset)" :placeholder="img.role === 'bootloader' ? $t('fw.esp.auto') : '0x…'" spellcheck="false" :class="{ invalid: !espRoleOk(img) }" :aria-label="$t('fw.esp.offsetFor', { name: img.name })" @change="setOffset(i, ($event.target as HTMLInputElement).value)" />
            </td>
            <td>{{ kb(img.data.length) }}</td>
            <td>{{ img.chipId === undefined ? '—' : chipNameById(img.chipId) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="espImages.length" class="muted small">{{ $t('fw.esp.offsetHint') }}<template v-if="espChipHint"> {{ $t('fw.esp.argsChip', { chip: espChipHint }) }}</template></p>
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
      <p v-if="viaTelemetry && mode !== 'esp'" class="err">{{ $t('fw.telemetryLink') }}</p>
      <template v-if="mode === 'dfu'">
        <p v-if="!usbOk" class="err">{{ $t('fw.dfu.noWebUsb') }}</p>
        <p class="muted small">{{ connected ? $t('fw.dfu.connectedHint') : $t('fw.dfu.manualHint') }}</p>
        <details class="small">
          <summary>{{ $t('fw.dfu.driversTitle') }}</summary>
          <p>{{ $t('fw.dfu.linux') }}</p>
          <pre>{{ UDEV_RULE }}</pre>
          <p>{{ $t('fw.dfu.windows') }}</p>
        </details>
      </template>
      <template v-else-if="!connected">
        <div class="method">
          <label v-if="serialOk"><input v-model="method" type="radio" value="serial" /> {{ $t('fw.viaUsb') }}</label>
          <label><input v-model="method" type="radio" value="websocket" /> {{ $t('fw.viaBridge') }}</label>
          <input v-if="method === 'websocket'" v-model.trim="wsUrl" class="ws" spellcheck="false" />
        </div>
        <p class="muted small">{{ method === 'serial' ? $t(mode === 'esp' ? 'fw.esp.usbHint' : 'fw.usbHint') : $t('fw.bridgeHint') }}</p>
      </template>
      <p v-else class="muted small">{{ mode === 'esp' ? $t('fw.esp.connectedHint') : $t('fw.connectedHint') }}</p>
      <button class="danger" :disabled="!canFlash" @click="askFlash">{{ $t(mode === 'dfu' ? 'fw.dfu.button' : 'fw.flashButton') }}</button>

      <div v-if="progress" class="progress">
        <ol class="steps">
          <li v-for="s in progress.steps" :key="s.key" :class="s.state">{{ s.label }}</li>
        </ol>
        <div v-if="progress.bar !== undefined" class="bar"><div :style="{ width: `${progress.bar * 100}%` }" /></div>
        <div v-if="fs.phase === 'need-port' && mode === 'apj'" class="need-port">
          {{ $t('fw.needPort') }}
          <button class="primary" @click="pickBootloaderPort">{{ $t('fw.selectPort') }}</button>
        </div>
        <div v-if="ds.phase === 'need-device' && mode === 'dfu'" class="need-port">
          {{ $t('fw.dfu.needDevice') }}
          <button class="primary" @click="dfu.pickDevice()">{{ $t('fw.dfu.selectDevice') }}</button>
        </div>
        <p v-if="progress.phase === 'done'" class="ok-text">
          {{ mode === 'dfu' ? $t('fw.dfu.done') : mode === 'esp' ? $t('fw.esp.done', { chip: es.chip }) : $t('fw.done') }}
          <button v-if="mode === 'apj'" class="primary" @click="flasher.reconnect()">{{ $t('fw.reconnect') }}</button>
        </p>
        <p v-if="progress.phase === 'failed'" class="err">
          {{ progress.error }}
          <template v-if="progress.erased"><br />{{ $t(`fw.erasedWarning${mode === 'apj' ? '' : `_${mode}`}`) }}</template>
          <template v-if="mode === 'dfu' && ds.hint"><br />{{ $t(`fw.dfu.${ds.hint}`) }}</template>
        </p>
        <ul class="log"><li v-for="(l, i) in progress.log" :key="i">{{ l }}</li></ul>
      </div>
    </section>

    <dialog ref="dialog" class="card">
      <h2>{{ $t(mode === 'dfu' ? 'fw.dfu.confirmTitle' : 'fw.confirmTitle') }}</h2>
      <p v-if="mode === 'apj'">{{ $t('fw.confirmText', { name: fw?.summary || '', git: fw?.gitIdentity || '' }) }}</p>
      <p v-else-if="mode === 'dfu'">{{ $t('fw.dfu.confirmText', { file: fileName }) }}</p>
      <p v-else>{{ $t('fw.esp.confirmText', { n: espImages.length }) }}</p>
      <ul>
        <li>{{ $t('fw.confirm1') }}</li>
        <li>{{ $t('fw.confirm2') }}</li>
      </ul>
      <footer>
        <button @click="dialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="danger" @click="startFlash">{{ $t(mode === 'dfu' ? 'fw.dfu.button' : 'fw.flashButton') }}</button>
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
.modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  margin-bottom: 0.25rem;
}
.modes button {
  background: transparent;
  border-color: transparent;
}
.modes button.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.note {
  margin: 0.75rem 0 0;
  padding: 0.6rem 0.8rem;
  border-radius: 0.375rem;
  background: var(--accent-bg);
  font-size: 0.85rem;
}
.esp-images {
  width: 100%;
  border-collapse: collapse;
  margin-top: 0.75rem;
  font-size: 0.85rem;
}
.esp-images th {
  text-align: left;
  color: var(--muted);
  font-weight: 500;
  padding: 0.25rem 0.5rem;
}
.esp-images td {
  padding: 0.25rem 0.5rem;
  border-top: 1px solid var(--border);
}
.esp-images input {
  width: 7rem;
  font-family: var(--mono);
}
.esp-images input.invalid {
  border-color: var(--error);
}
details.small {
  font-size: 0.8rem;
  margin: 0.4rem 0 0.75rem;
}
details pre {
  font-family: var(--mono);
  font-size: 0.75rem;
  background: var(--bg);
  padding: 0.5rem;
  border-radius: 0.375rem;
  overflow-x: auto;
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
