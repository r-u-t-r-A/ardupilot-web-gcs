import { reactive } from 'vue';
import { MAV_CMD } from '@gcs/mavlink';
import { MavlinkSerializer } from '@gcs/mavlink';
import { Bootloader, type Apj, type BoardInfo, type FlashStep } from '@gcs/flasher';
import { WebSerialTransport, WebSocketTransport, type Transport } from '@gcs/transport';
import { useLinkStore } from '../stores/link.ts';

/** Where the board is: a serial port (WebSerial) or a ws-bridge URL relaying one. */
export type PortSource = { kind: 'serial'; port: SerialPort } | { kind: 'websocket'; url: string };

export type FlashPhase = 'idle' | 'rebooting' | 'need-port' | 'flashing' | 'done' | 'failed';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Drives a firmware upload: get the board into its bootloader (via the current MAVLink link,
 * or by sending the reboot command on a freshly opened port), wait for it to re-enumerate,
 * then identify / erase / program / verify / reboot.
 */
export function useFlasher() {
  const link = useLinkStore();
  const state = reactive({
    phase: 'idle' as FlashPhase,
    step: undefined as FlashStep | undefined,
    fraction: undefined as number | undefined,
    log: [] as string[],
    error: undefined as string | undefined,
    /** True once erasing started: a failure after this leaves the board without firmware. */
    erased: false,
    info: undefined as BoardInfo | undefined,
    /** The source to reconnect to afterwards. */
    source: undefined as PortSource | undefined,
  });
  let portWaiter: ((p: SerialPort) => void) | undefined;
  const log = (s: string) => state.log.push(s);

  /** Called from the "select the bootloader port" button (needs a user gesture). */
  function providePort(port: SerialPort) {
    portWaiter?.(port);
  }

  /** Wait for the board to come back after a reboot; ask the user to pick it if we can't find it. */
  async function waitForBoard(src: PortSource): Promise<PortSource> {
    if (src.kind === 'websocket') {
      await sleep(1500); // the bridge reopens the serial port when it reappears
      return src;
    }
    const info = src.port.getInfo();
    await sleep(1000); // let the old device disappear
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const ports = await navigator.serial.getPorts();
      const match = ports.find((p) => p !== src.port && p.getInfo().usbVendorId === info.usbVendorId && p.getInfo().usbProductId === info.usbProductId)
        ?? ports.find((p) => p.getInfo().usbVendorId === info.usbVendorId && p.getInfo().usbProductId === info.usbProductId);
      if (match) return { kind: 'serial', port: match };
      await sleep(300);
    }
    // The bootloader enumerates as a different device the browser has no permission for yet.
    log('Bootloader port not found automatically: please select it.');
    state.phase = 'need-port';
    const port = await new Promise<SerialPort>((resolve) => (portWaiter = resolve));
    portWaiter = undefined;
    state.phase = 'flashing';
    return { kind: 'serial', port };
  }

  async function openSource(src: PortSource, bl: Bootloader): Promise<Transport> {
    const t = src.kind === 'serial' ? new WebSerialTransport(src.port, { baudRate: 115200 }) : new WebSocketTransport(src.url);
    let lastError: unknown;
    for (let i = 0; i < 10; i++) {
      try {
        await t.open({ data: (c) => bl.receive(c), close: () => undefined });
        return t;
      } catch (e) {
        lastError = e; // the device may still be enumerating
        await sleep(500);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Could not open the port');
  }

  /** On a port that is still running ArduPilot: ask it to reboot into its bootloader. */
  async function rebootViaMavlink(t: Transport) {
    const ser = new MavlinkSerializer(255, 190);
    for (const target of [1, 0]) {
      await t.write(ser.encode('COMMAND_LONG', { target_system: target, target_component: target, command: MAV_CMD.MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN, param1: 3 })).catch(() => undefined);
    }
  }

  async function flash(fw: Apj, given?: PortSource) {
    Object.assign(state, { phase: 'rebooting', step: undefined, fraction: undefined, log: [], error: undefined, erased: false, info: undefined });
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    let t: Transport | undefined;
    const bl = new Bootloader({ write: (d) => t!.write(d) }, log);
    try {
      let src = given;
      const current = link.currentTransport();
      if (link.connection === 'connected' && current) {
        // Flash the vehicle we are connected to: reboot it into the bootloader over MAVLink.
        src = current instanceof WebSerialTransport ? { kind: 'serial', port: current.port } : { kind: 'websocket', url: (current as WebSocketTransport).url };
        log('Rebooting the autopilot into its bootloader…');
        await link.call('rebootToBootloader');
        await link.disconnect();
        src = await waitForBoard(src);
      } else if (!src) {
        throw new Error('No port selected');
      }
      state.source = src;
      t = await openSource(src, bl);
      state.phase = 'flashing';
      try {
        await bl.sync(1500);
      } catch {
        // Not in the bootloader yet: probably the application. Ask it to reboot, then reconnect.
        log('Board is running its application: asking it to reboot into the bootloader…');
        await rebootViaMavlink(t);
        await t.close().catch(() => undefined);
        state.phase = 'rebooting';
        src = await waitForBoard(src);
        state.source = src;
        t = await openSource(src, bl);
        state.phase = 'flashing';
      }
      state.info = await bl.flash(
        fw,
        (p) => {
          state.step = p.step;
          state.fraction = p.fraction;
          if (p.step === 'erase') state.erased = true;
        },
        10_000,
      );
      log('Done. The board is rebooting with the new firmware.');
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

  /** Connect the GCS to the freshly flashed board. */
  async function reconnect() {
    const src = state.source;
    if (!src) return;
    const back = await waitForBoard(src);
    await link.connect(back.kind === 'serial' ? new WebSerialTransport(back.port) : new WebSocketTransport(back.url));
  }

  return { state, flash, providePort, reconnect };
}
