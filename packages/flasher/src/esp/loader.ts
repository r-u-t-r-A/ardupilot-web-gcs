import { slipEncode, SlipDecoder } from './slip.ts';
import { md5, toHex } from './md5.ts';
import { chipByMagic, CHIP_DETECT_MAGIC_REG, ESP8266_MAGIC, type EspChip } from './chips.ts';

/**
 * Espressif ROM serial bootloader client: the protocol esptool.py speaks
 * (https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/serial-protocol.html).
 * Uses the ROM loader only (no RAM stub): compressed writes (FLASH_DEFL_*), MD5 verification
 * (SPI_FLASH_MD5) and, where the transport can, a faster baud rate.
 */
export const ESP_CMD = {
  FLASH_BEGIN: 0x02, FLASH_DATA: 0x03, FLASH_END: 0x04, SYNC: 0x08, READ_REG: 0x0a,
  SPI_SET_PARAMS: 0x0b, SPI_ATTACH: 0x0d, CHANGE_BAUDRATE: 0x0f,
  FLASH_DEFL_BEGIN: 0x10, FLASH_DEFL_DATA: 0x11, FLASH_DEFL_END: 0x12, SPI_FLASH_MD5: 0x13,
} as const;
const ROM_ERRORS: Record<number, string> = { 0x05: 'invalid message', 0x06: 'failed to act on message', 0x07: 'invalid CRC', 0x08: 'flash write error', 0x09: 'flash read error', 0x0a: 'flash read length error', 0x0b: 'deflate error' };
export const FLASH_WRITE_SIZE = 0x400; // ROM loader block size
const CHECKSUM_SEED = 0xef;

export interface EspIo {
  write(data: Uint8Array): Promise<void>;
  /** DTR/RTS (true = asserted). Without it the user must enter download mode by hand. */
  setSignals?(s: { dtr?: boolean; rts?: boolean }): Promise<void>;
  setBaud?(baud: number): Promise<void>;
}

export class EspError extends Error {}

export type EspStep = 'connect' | 'erase' | 'write' | 'verify' | 'reset' | 'done';
export interface EspProgress {
  step: EspStep;
  /** Index of the image being written. */
  image?: number;
  done: number;
  total: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** zlib (RFC 1950) stream, which is what the ROM's inflater expects; CompressionStream exists in browsers and Node >= 18. */
export async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const checksum = (data: Uint8Array): number => data.reduce((s, b) => s ^ b, CHECKSUM_SEED);

interface EspReply {
  op: number;
  value: number;
  data: Uint8Array;
}

export class EspLoader {
  private decoder = new SlipDecoder((f) => this.onFrame(f));
  private waiter?: { op: number; resolve: (r: EspReply) => void };
  private queue: EspReply[] = [];
  chip?: EspChip;

  constructor(
    private readonly io: EspIo,
    private readonly log: (s: string) => void = () => undefined,
  ) {}

  receive(chunk: Uint8Array): void {
    this.decoder.push(chunk);
  }

  private onFrame(f: Uint8Array) {
    if (f.length < 8 || f[0] !== 0x01) return; // not a response (or boot-log noise)
    const r: EspReply = { op: f[1], value: new DataView(f.buffer, f.byteOffset).getUint32(4, true), data: f.subarray(8, 8 + (f[2] | (f[3] << 8))) };
    if (this.waiter && this.waiter.op === r.op) {
      const w = this.waiter;
      this.waiter = undefined;
      w.resolve(r);
    } else {
      this.queue.push(r);
      if (this.queue.length > 32) this.queue.shift();
    }
  }

  private async send(op: number, data: Uint8Array, check = 0): Promise<void> {
    const pkt = new Uint8Array(8 + data.length);
    const dv = new DataView(pkt.buffer);
    pkt[0] = 0x00;
    pkt[1] = op;
    dv.setUint16(2, data.length, true);
    dv.setUint32(4, check >>> 0, true);
    pkt.set(data, 8);
    await this.io.write(slipEncode(pkt));
  }

  private wait(op: number, timeoutMs: number): Promise<EspReply> {
    const i = this.queue.findIndex((r) => r.op === op);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new EspError(`No reply to command 0x${op.toString(16)} (timeout)`));
      }, timeoutMs);
      this.waiter = { op, resolve: (r) => { clearTimeout(timer); resolve(r); } };
    });
  }

  /** Send a command and check the ROM's status bytes (the last 4 of the reply data; 2 on ESP8266). */
  async command(op: number, data: Uint8Array = new Uint8Array(0), opts: { check?: number; timeoutMs?: number } = {}): Promise<EspReply> {
    this.queue = this.queue.filter((r) => r.op !== op); // drop stale replies
    await this.send(op, data, opts.check);
    const r = await this.wait(op, opts.timeoutMs ?? 3000);
    const statusLen = r.data.length >= 4 ? 4 : 2;
    const st = r.data.subarray(r.data.length - statusLen);
    if (st[0] !== 0) throw new EspError(`ROM loader refused command 0x${op.toString(16)}: ${ROM_ERRORS[st[1]] ?? `error 0x${st[1].toString(16)}`}`);
    return { ...r, data: r.data.subarray(0, r.data.length - statusLen) };
  }

  private static words(...w: number[]): Uint8Array {
    const b = new Uint8Array(w.length * 4);
    const dv = new DataView(b.buffer);
    w.forEach((x, i) => dv.setUint32(i * 4, x >>> 0, true));
    return b;
  }

  /** SYNC: 0x07 0x07 0x12 0x20 then 32 x 0x55 (lets the ROM detect the baud rate). It answers several times. */
  async sync(attempts = 5): Promise<boolean> {
    const payload = Uint8Array.from([0x07, 0x07, 0x12, 0x20, ...Array(32).fill(0x55)]);
    for (let i = 0; i < attempts; i++) {
      try {
        await this.command(ESP_CMD.SYNC, payload, { timeoutMs: 120 });
        await sleep(100);
        this.queue = []; // the extra SYNC replies
        return true;
      } catch {
        /* not listening yet */
      }
    }
    return false;
  }

  /**
   * Reset into download mode with DTR/RTS, the way esptool does for the usual auto-reset
   * circuit (DTR -> IO0, RTS -> EN, through two transistors) or Espressif's USB-Serial/JTAG.
   */
  private async resetToBootloader(usbJtag: boolean) {
    const s = (dtr: boolean, rts: boolean) => this.io.setSignals!({ dtr, rts });
    if (usbJtag) {
      await s(false, false);
      await sleep(100);
      await s(true, false); // IO0 low
      await sleep(100);
      await s(false, true); // reset (going through (1,1) rather than (0,0))
      await sleep(100);
      await s(false, false); // out of reset, IO0 was low: download mode
    } else {
      await s(false, true); // IO0 high, EN low: in reset
      await sleep(100);
      await s(true, false); // IO0 low, EN high: boots into the ROM loader
      await sleep(50);
      await s(false, false); // release IO0
    }
  }

  /** Get the chip into its ROM loader and in sync. Tries both reset strategies, then plain sync (manual BOOT button). */
  async connect(usbJtag = false): Promise<EspChip> {
    let ok = false;
    if (this.io.setSignals) {
      for (const strategy of usbJtag ? [true, false] : [false, true]) {
        await this.resetToBootloader(strategy);
        if ((ok = await this.sync())) break;
      }
    }
    if (!ok) ok = await this.sync(10);
    if (!ok) throw new EspError('The ESP32 does not answer. Hold its BOOT button, press and release RESET (or replug it), release BOOT, then try again.');
    const magic = (await this.command(ESP_CMD.READ_REG, EspLoader.words(CHIP_DETECT_MAGIC_REG))).value >>> 0;
    if (magic === ESP8266_MAGIC) throw new EspError('This is an ESP8266, which ArduPilot does not support');
    const chip = chipByMagic(magic);
    if (!chip) throw new EspError(`Unknown Espressif chip (magic 0x${magic.toString(16)})`);
    this.chip = chip;
    this.log(`Connected to ${chip.name} ROM loader`);
    return chip;
  }

  /** Switch to a faster baud rate (ROM: second word 0). */
  async changeBaud(baud: number): Promise<boolean> {
    if (!this.io.setBaud) return false;
    await this.command(ESP_CMD.CHANGE_BAUDRATE, EspLoader.words(baud, 0));
    await this.io.setBaud(baud);
    await sleep(50);
    this.queue = [];
    this.log(`Baud rate ${baud}`);
    return true;
  }

  /** SPI_ATTACH (the ROM needs it before flash access) and SPI_SET_PARAMS (flash geometry). */
  async attachFlash(flashSize: number): Promise<void> {
    await this.command(ESP_CMD.SPI_ATTACH, new Uint8Array(8));
    await this.command(ESP_CMD.SPI_SET_PARAMS, EspLoader.words(0, flashSize, 64 * 1024, 4 * 1024, 256, 0xffff));
  }

  /**
   * Write one image compressed, then compare the ROM's MD5 of the flash with ours.
   * The ROM erases the whole region at FLASH_DEFL_BEGIN, so that reply can take a while.
   */
  async writeImage(offset: number, raw: Uint8Array, onProgress: (done: number, total: number, step: 'erase' | 'write' | 'verify') => void = () => undefined): Promise<void> {
    const chip = this.chip;
    if (!chip) throw new EspError('Not connected');
    const pad = (4 - (raw.length % 4)) % 4;
    const data = new Uint8Array(raw.length + pad).fill(0xff);
    data.set(raw);
    const comp = await zlibDeflate(data);
    const blocks = Math.ceil(comp.length / FLASH_WRITE_SIZE);
    const eraseSize = Math.ceil(data.length / FLASH_WRITE_SIZE) * FLASH_WRITE_SIZE;
    const mb = eraseSize / (1024 * 1024);
    onProgress(0, data.length, 'erase');
    const begin = chip.beginHasEncryptFlag ? EspLoader.words(eraseSize, blocks, FLASH_WRITE_SIZE, offset, 0) : EspLoader.words(eraseSize, blocks, FLASH_WRITE_SIZE, offset);
    await this.command(ESP_CMD.FLASH_DEFL_BEGIN, begin, { timeoutMs: Math.max(3000, 30_000 * mb) });
    for (let seq = 0; seq < blocks; seq++) {
      const block = comp.subarray(seq * FLASH_WRITE_SIZE, (seq + 1) * FLASH_WRITE_SIZE);
      const pkt = new Uint8Array(16 + block.length);
      pkt.set(EspLoader.words(block.length, seq, 0, 0));
      pkt.set(block, 16);
      await this.command(ESP_CMD.FLASH_DEFL_DATA, pkt, { check: checksum(block), timeoutMs: 10_000 });
      onProgress(Math.round((data.length * (seq + 1)) / blocks), data.length, 'write');
    }
    onProgress(data.length, data.length, 'verify');
    const r = await this.command(ESP_CMD.SPI_FLASH_MD5, EspLoader.words(offset, data.length, 0, 0), { timeoutMs: Math.max(3000, 8000 * mb) });
    // ROM loader: 32 ASCII hex digits; a stub would send 16 raw bytes
    const got = r.data.length >= 32 ? new TextDecoder().decode(r.data.subarray(0, 32)).toLowerCase() : toHex(r.data.subarray(0, 16));
    const want = toHex(md5(data));
    if (got !== want) throw new EspError(`Verification failed at 0x${offset.toString(16)}: flash MD5 ${got}, expected ${want}`);
  }

  /** Leave the loader: FLASH_DEFL_END "reboot", then pulse EN (RTS) for a clean hardware reset. */
  async reset(): Promise<void> {
    await this.command(ESP_CMD.FLASH_DEFL_END, EspLoader.words(0), { timeoutMs: 500 }).catch(() => undefined);
    if (this.io.setSignals) {
      await this.io.setSignals({ dtr: false, rts: true });
      await sleep(100);
      await this.io.setSignals({ dtr: false, rts: false });
    }
  }
}

/** Flash size to tell the ROM: the next power of two that holds every image, at least 4 MB (the common module size). */
export const flashSizeFor = (end: number): number => {
  let s = 4 * 1024 * 1024;
  while (s < end) s *= 2;
  return s;
};
