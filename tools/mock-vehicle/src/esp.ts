import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { CHIP_DETECT_MAGIC_REG, ESP_CHIPS, ESP_CMD, SlipDecoder, slipEncode, type EspChip } from '@gcs/flasher';

export interface SimEspOptions {
  send: (b: Uint8Array) => void;
  chip?: 'ESP32' | 'ESP32-S3';
  flashSize?: number;
  /** Start in the ROM loader (as if BOOT was held), e.g. for a TCP mock where DTR/RTS can't reach. */
  downloadMode?: boolean;
  /** IO0 strapped low: every reset lands in the ROM loader (the TCP mock, where DTR/RTS can't reach). */
  strappedForDownload?: boolean;
  /** Bytes are garbled unless host and chip agree on the baud rate (in-process tests only). */
  enforceBaud?: boolean;
  /** Corrupt one written byte at this flash address (to test MD5 verification). */
  corruptAt?: number;
}

/**
 * The ESP32 / ESP32-S3 ROM serial loader, as esptool's serial-protocol docs describe it:
 * SLIP framed requests, 4 status bytes per reply, several replies to SYNC, flash erased by
 * FLASH_DEFL_BEGIN and written from a zlib stream. The classic auto-reset circuit is modelled
 * (RTS -> EN, DTR -> IO0, inverted through transistors), so the reset sequence is tested.
 */
export class SimEspRom {
  readonly chip: EspChip;
  readonly flash: Uint8Array;
  mode: 'app' | 'download';
  /** What reached flash: [offset, length] per FLASH_DEFL session. */
  writes: [number, number][] = [];
  resets = 0;
  deviceBaud = 115200;
  hostBaud = 115200;
  flashSizeParam = 0;
  attached = false;
  private decoder = new SlipDecoder((f) => this.onFrame(f));
  private session?: { offset: number; eraseSize: number; blocks: number; seq: number; parts: Uint8Array[] };
  private en = true;
  private io0 = true;

  constructor(private readonly opts: SimEspOptions) {
    this.chip = ESP_CHIPS.find((c) => c.name === (opts.chip ?? 'ESP32'))!;
    this.flash = new Uint8Array(opts.flashSize ?? 4 * 1024 * 1024).fill(0x5a);
    this.mode = opts.downloadMode ? 'download' : 'app';
  }

  private signals = { dtr: false, rts: false };
  /** Host side of DTR/RTS. EN is low only when RTS is asserted alone; IO0 is low only when DTR is asserted alone. */
  setSignals(s: { dtr?: boolean; rts?: boolean }) {
    Object.assign(this.signals, s);
    const en = !(this.signals.rts && !this.signals.dtr);
    const io0 = !(this.signals.dtr && !this.signals.rts);
    if (!this.en && en) this.boot(!io0); // IO0 low at reset release = download mode
    this.en = en;
    this.io0 = io0;
  }

  private boot(download: boolean) {
    download ||= !!this.opts.strappedForDownload;
    this.resets++;
    this.mode = download ? 'download' : 'app';
    this.deviceBaud = 115200;
    this.session = undefined;
    const log = download
      ? 'ets Jul 29 2019 12:21:46\r\n\r\nrst:0x1 (POWERON_RESET),boot:0x3 (DOWNLOAD_BOOT(UART0/UART1/SDIO_REI_REO_V2))\r\nwaiting for download\r\n'
      : 'ets Jul 29 2019 12:21:46\r\n\r\nrst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)\r\nArduPilot ESP32 booting...\r\n';
    this.out(new TextEncoder().encode(log));
  }

  private out(b: Uint8Array) {
    queueMicrotask(() => this.opts.send(b));
  }

  receive(chunk: Uint8Array): void {
    if (this.mode !== 'download') return;
    if (this.opts.enforceBaud && this.hostBaud !== this.deviceBaud) return; // garbage at the wrong baud rate
    this.decoder.push(chunk);
  }

  private reply(op: number, value = 0, data: Uint8Array = new Uint8Array(0), error = 0) {
    const body = new Uint8Array(8 + data.length + 4);
    const dv = new DataView(body.buffer);
    body[0] = 0x01;
    body[1] = op;
    dv.setUint16(2, data.length + 4, true);
    dv.setUint32(4, value >>> 0, true);
    body.set(data, 8);
    body[8 + data.length] = error ? 1 : 0;
    body[9 + data.length] = error;
    this.out(slipEncode(body));
  }

  private onFrame(f: Uint8Array) {
    if (f.length < 8 || f[0] !== 0x00) return;
    const op = f[1];
    const dv = new DataView(f.buffer, f.byteOffset);
    const len = dv.getUint16(2, true);
    const check = dv.getUint32(4, true);
    const data = f.subarray(8, 8 + len);
    const w = (i: number) => new DataView(data.buffer, data.byteOffset).getUint32(i * 4, true);
    switch (op) {
      case ESP_CMD.SYNC:
        for (let i = 0; i < 8; i++) this.reply(op, 0x20120707);
        return;
      case ESP_CMD.READ_REG:
        return this.reply(op, w(0) === CHIP_DETECT_MAGIC_REG ? this.chip.magic[0] : 0);
      case ESP_CMD.SPI_ATTACH:
        if (len !== 8) return this.reply(op, 0, undefined, 0x05);
        this.attached = true;
        return this.reply(op);
      case ESP_CMD.SPI_SET_PARAMS:
        this.flashSizeParam = w(1);
        return this.reply(op);
      case ESP_CMD.CHANGE_BAUDRATE:
        this.reply(op);
        queueMicrotask(() => queueMicrotask(() => (this.deviceBaud = w(0)))); // after the reply leaves
        return;
      case ESP_CMD.FLASH_DEFL_BEGIN: {
        const words = this.chip.beginHasEncryptFlag ? 5 : 4;
        if (len !== words * 4 || !this.attached) return this.reply(op, 0, undefined, 0x05);
        const [eraseSize, blocks, , offset] = [w(0), w(1), w(2), w(3)];
        if (offset + eraseSize > Math.min(this.flash.length, this.flashSizeParam || Infinity)) return this.reply(op, 0, undefined, 0x06);
        const start = Math.floor(offset / 4096) * 4096;
        this.flash.fill(0xff, start, Math.ceil((offset + eraseSize) / 4096) * 4096);
        this.session = { offset, eraseSize, blocks, seq: 0, parts: [] };
        return this.reply(op);
      }
      case ESP_CMD.FLASH_DEFL_DATA: {
        const s = this.session;
        const size = w(0);
        const block = data.subarray(16, 16 + size);
        if (!s || w(1) !== s.seq || block.length !== size) return this.reply(op, 0, undefined, 0x05);
        if (block.reduce((x, b) => x ^ b, 0xef) !== check) return this.reply(op, 0, undefined, 0x07);
        s.parts.push(block.slice());
        s.seq++;
        if (s.seq === s.blocks) {
          let raw: Uint8Array;
          try {
            raw = inflateSync(Buffer.concat(s.parts));
          } catch {
            return this.reply(op, 0, undefined, 0x0b);
          }
          if (raw.length > s.eraseSize) return this.reply(op, 0, undefined, 0x0b);
          for (let i = 0; i < raw.length; i++) this.flash[s.offset + i] &= raw[i]; // flash can only clear bits
          if (this.opts.corruptAt !== undefined && this.opts.corruptAt >= s.offset && this.opts.corruptAt < s.offset + raw.length) this.flash[this.opts.corruptAt] ^= 0x10;
          this.writes.push([s.offset, raw.length]);
          this.session = undefined;
        }
        return this.reply(op);
      }
      case ESP_CMD.SPI_FLASH_MD5: {
        const [addr, size] = [w(0), w(1)];
        const hex = createHash('md5').update(this.flash.subarray(addr, addr + size)).digest('hex');
        return this.reply(op, 0, new TextEncoder().encode(hex));
      }
      case ESP_CMD.FLASH_DEFL_END:
      case ESP_CMD.FLASH_END:
        this.reply(op);
        if (w(0) === 0) queueMicrotask(() => this.boot(false)); // 0 = reboot into the application
        return;
      default:
        return this.reply(op, 0, undefined, 0x05);
    }
  }

  read(addr: number, len: number): Uint8Array {
    return this.flash.slice(addr, addr + len);
  }
}
