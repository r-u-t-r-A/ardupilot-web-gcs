import { reactive } from 'vue';
import { EspLoader, ESPRESSIF_USB_VID, flashSizeFor, resolveEspImages, type EspImage, type EspStep } from '@gcs/flasher';
import { WebSerialTransport, WebSocketTransport, type Transport } from '@gcs/transport';
import { useLinkStore } from '../stores/link.ts';
import type { PortSource } from './flasher.ts';

export type EspPhase = 'idle' | 'flashing' | 'done' | 'failed';

/**
 * ESP32 / ESP32-S3 flashing through the chip's ROM serial loader (esptool's protocol):
 * DTR/RTS reset into download mode, compressed writes, MD5 verification, reset.
 */
export function useEspFlasher() {
  const link = useLinkStore();
  const state = reactive({
    phase: 'idle' as EspPhase,
    step: undefined as EspStep | undefined,
    image: 0,
    images: 0,
    fraction: undefined as number | undefined,
    log: [] as string[],
    error: undefined as string | undefined,
    erased: false,
    chip: undefined as string | undefined,
    source: undefined as PortSource | undefined,
  });
  const log = (s: string) => state.log.push(s);

  async function flash(images: EspImage[], given: PortSource | undefined, baud = 460800) {
    Object.assign(state, { phase: 'flashing', step: 'connect', image: 0, images: images.length, fraction: undefined, log: [], error: undefined, erased: false, chip: undefined });
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    let t: Transport | undefined;
    try {
      let src = given;
      const current = link.currentTransport();
      if (link.connection === 'connected' && current) {
        // Flash the board we're connected to (ArduPilot on an ESP32): free its port first
        src = current instanceof WebSerialTransport ? { kind: 'serial', port: current.port } : { kind: 'websocket', url: (current as WebSocketTransport).url };
        await link.disconnect();
      }
      if (!src) throw new Error('No port selected');
      state.source = src;
      t = src.kind === 'serial' ? new WebSerialTransport(src.port, { baudRate: 115200 }) : new WebSocketTransport(src.url);
      const loader = new EspLoader({ write: (d) => t!.write(d), setSignals: t.setSignals?.bind(t), setBaud: t.setBaud?.bind(t) }, log);
      await t.open({ data: (c) => loader.receive(c), close: () => undefined });
      const usbJtag = src.kind === 'serial' && src.port.getInfo().usbVendorId === ESPRESSIF_USB_VID;
      const chip = await loader.connect(usbJtag);
      state.chip = chip.name;
      const plan = resolveEspImages(images, chip); // refuses wrong-chip images before anything is erased
      const end = Math.max(...plan.map((p) => p.offset + p.image.data.length));
      if (baud > 115200 && !usbJtag) await loader.changeBaud(baud).catch((e) => log(`Staying at 115200 baud (${e instanceof Error ? e.message : e})`));
      await loader.attachFlash(flashSizeFor(end));
      for (let i = 0; i < plan.length; i++) {
        const { offset, image } = plan[i];
        state.image = i + 1;
        log(`Writing ${image.name} at 0x${offset.toString(16)} (${(image.data.length / 1024).toFixed(0)} KB)`);
        await loader.writeImage(offset, image.data, (done, total, step) => {
          state.step = step;
          state.fraction = total ? done / total : undefined;
          if (step === 'erase') state.erased = true;
        });
      }
      state.step = 'reset';
      await loader.reset();
      state.step = 'done';
      log('Done. The board is restarting with the new firmware.');
      state.phase = 'done';
    } catch (e) {
      state.error = e instanceof Error ? e.message : String(e);
      log(`Failed: ${state.error}`);
      state.phase = 'failed';
    } finally {
      window.removeEventListener('beforeunload', guard);
      await t?.close().catch(() => undefined);
    }
  }

  return { state, flash };
}
