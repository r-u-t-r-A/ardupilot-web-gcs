/// <reference types="w3c-web-serial" />
import type { Transport, TransportEvents } from './transport.ts';

export interface WebSerialOptions {
  baudRate?: number;
}

/** USB VID/PID filters for the "choose a port" dialog (all ports are still selectable). */
export const AUTOPILOT_USB_FILTERS: SerialPortFilter[] = [
  { usbVendorId: 0x1209 }, // ArduPilot (pid.codes) — ArduPilot ChibiOS boards
  { usbVendorId: 0x2dae }, // CubePilot / Hex
  { usbVendorId: 0x26ac }, // 3DR / PX4 bootloader
  { usbVendorId: 0x0483 }, // STMicroelectronics (many F4/H7 boards, DFU)
  { usbVendorId: 0x3162 }, // Holybro
  { usbVendorId: 0x2341 }, // Arduino (legacy APM)
];

export class WebSerialTransport implements Transport {
  readonly kind = 'serial' as const;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  /** Held for the whole session: the stream's writer queues writes, so callers may overlap. */
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private events?: TransportEvents;
  private closing = false;
  /** Set while setBaud() closes and reopens the port: the read loop ending is not a disconnect. */
  private reopening = false;
  private loop?: Promise<void>;

  constructor(
    readonly port: SerialPort,
    private readonly options: WebSerialOptions = {},
  ) {}

  /** Shows the browser's port chooser. Must be called from a user gesture. */
  static async request(options?: WebSerialOptions): Promise<WebSerialTransport> {
    const port = await navigator.serial.requestPort({ filters: [] });
    return new WebSerialTransport(port, options);
  }

  /** Ports the user already granted on a previous visit (no prompt needed). */
  static async granted(options?: WebSerialOptions): Promise<WebSerialTransport[]> {
    return (await navigator.serial.getPorts()).map((p) => new WebSerialTransport(p, options));
  }

  get label(): string {
    const i = this.port.getInfo();
    if (i.usbVendorId === undefined) return 'Serial port';
    const hex = (n?: number) => (n ?? 0).toString(16).padStart(4, '0');
    return `USB ${hex(i.usbVendorId)}:${hex(i.usbProductId)}`;
  }

  async open(events: TransportEvents): Promise<void> {
    this.events = events;
    this.closing = false;
    // USB CDC ignores the baud rate, but telemetry radios on USB-serial adapters need it.
    await this.port.open({ baudRate: this.options.baudRate ?? 115200, bufferSize: 64 * 1024 });
    this.writer = this.port.writable?.getWriter();
    this.loop = this.readLoop();
  }

  private async readLoop(): Promise<void> {
    let error: Error | undefined;
    try {
      while (this.port.readable && !this.closing && !this.reopening) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            if (value?.length) this.events?.data(value);
          }
        } finally {
          this.reader.releaseLock();
          this.reader = undefined;
        }
      }
    } catch (e) {
      // NetworkError when the device is unplugged; BreakError/FramingError are recoverable
      // in theory, but for an autopilot link we treat any read failure as a disconnect.
      error = e instanceof Error ? e : new Error(String(e));
    }
    if (!this.closing && !this.reopening) {
      this.closing = true;
      await this.releaseAndClose();
      this.events?.close(error ?? new Error('Serial port closed'));
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.writer) throw new Error('Serial port is not open');
    await this.writer.write(data);
  }

  async setSignals(s: { dtr?: boolean; rts?: boolean }): Promise<void> {
    await this.port.setSignals({ dataTerminalReady: s.dtr, requestToSend: s.rts });
  }

  /** WebSerial can only change the baud rate by reopening the port; the session (events) carries on. */
  async setBaud(baud: number): Promise<void> {
    this.reopening = true;
    try {
      await this.reader?.cancel().catch(() => undefined);
      await this.loop;
      this.writer?.releaseLock();
      this.writer = undefined;
      await this.port.close();
      await this.port.open({ baudRate: baud, bufferSize: 64 * 1024 });
      this.writer = this.port.writable?.getWriter();
    } finally {
      this.reopening = false;
    }
    this.loop = this.readLoop();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    await this.reader?.cancel().catch(() => undefined);
    await this.loop; // the loop releases the reader lock on its way out
    await this.releaseAndClose();
    this.events?.close();
  }

  /** port.close() rejects while either stream is locked, so release the writer first. */
  private async releaseAndClose(): Promise<void> {
    this.writer?.releaseLock();
    this.writer = undefined;
    await this.port.close().catch(() => undefined);
  }
}
