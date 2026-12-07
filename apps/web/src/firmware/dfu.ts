import { reactive } from 'vue';
import { DfuseDevice, STM32_DFU, WebUsbDfu, type DfuStep, type Segment } from '@gcs/flasher';
import { useLinkStore } from '../stores/link.ts';

export type DfuPhase = 'idle' | 'rebooting' | 'need-device' | 'flashing' | 'done' | 'failed';
/** Why the device could not be opened, when it's a known platform problem. */
export type DfuHint = '' | 'linux' | 'windows';

export const isWebUsbSupported = (): boolean => typeof navigator !== 'undefined' && 'usb' in navigator;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * STM32 ROM bootloader (USB DFU) flashing over WebUSB: installs a "_with_bl.hex" (ArduPilot
 * bootloader + firmware) on a board that has no ArduPilot bootloader yet, or recovers one.
 * A board running ArduPilot is rebooted into DFU over MAVLink; otherwise the user holds BOOT
 * while plugging it in.
 */
export function useDfuFlasher() {
  const link = useLinkStore();
  const state = reactive({
    phase: 'idle' as DfuPhase,
    step: undefined as DfuStep | undefined,
    fraction: undefined as number | undefined,
    log: [] as string[],
    error: undefined as string | undefined,
    erased: false,
    hint: '' as DfuHint,
  });
  const log = (s: string) => state.log.push(s);
  let deviceWaiter: ((d: USBDevice) => void) | undefined;

  /** From the "select the DFU device" button (requestDevice needs a user gesture). */
  async function pickDevice() {
    try {
      deviceWaiter?.(await navigator.usb.requestDevice({ filters: [STM32_DFU] }));
    } catch {
      /* dismissed: keep waiting */
    }
  }

  async function findGranted(ms: number): Promise<USBDevice | undefined> {
    const deadline = Date.now() + ms;
    do {
      const d = (await WebUsbDfu.granted())[0];
      if (d) return d.device;
      await sleep(300);
    } while (Date.now() < deadline);
    return undefined;
  }

  async function flash(segments: Segment[], device?: USBDevice) {
    Object.assign(state, { phase: 'rebooting', step: undefined, fraction: undefined, log: [], error: undefined, erased: false, hint: '' });
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    let dfu: WebUsbDfu | undefined;
    try {
      if (!device && link.connection === 'connected') {
        log('Rebooting the autopilot into its ROM (DFU) bootloader…');
        await link.call('rebootToRomBootloader');
        await link.disconnect();
        await sleep(1500); // USB re-enumeration
      }
      device ??= await findGranted(6000);
      if (!device) {
        log('DFU device not found automatically: please select it.');
        state.phase = 'need-device';
        device = await new Promise<USBDevice>((resolve) => (deviceWaiter = resolve));
        deviceWaiter = undefined;
      }
      state.phase = 'flashing';
      dfu = new WebUsbDfu(device);
      await dfu.open();
      log(`${dfu.label}: ${dfu.memoryName.trim()}`);
      const dev = new DfuseDevice(dfu, dfu.sectors, dfu.transferSize, log);
      const sectors = dev.sectorsFor(segments); // refuses an image that doesn't fit, before erasing
      log(`Erasing ${sectors.length} sectors, writing ${(segments.reduce((n, s) => n + s.data.length, 0) / 1024).toFixed(0)} KB`);
      await dev.flash(segments, (p) => {
        state.step = p.step;
        state.fraction = p.total ? p.done / p.total : undefined;
        if (p.step === 'erase') state.erased = true;
      });
      log('Done. The board is starting its new bootloader and firmware.');
      state.phase = 'done';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof DOMException && (e.name === 'SecurityError' || e.name === 'NetworkError' || /access denied/i.test(msg))) {
        state.hint = /Windows/.test(navigator.userAgent) ? 'windows' : /Linux/.test(navigator.userAgent) ? 'linux' : '';
      }
      state.error = msg;
      log(`Failed: ${msg}`);
      state.phase = 'failed';
    } finally {
      window.removeEventListener('beforeunload', guard);
      await dfu?.close();
    }
  }

  return { state, flash, pickDevice };
}
