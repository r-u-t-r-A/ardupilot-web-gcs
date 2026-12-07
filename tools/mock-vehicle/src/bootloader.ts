import { BL, INFO, firmwareCrc } from '@gcs/flasher';

export interface SimBootloaderOptions {
  send(bytes: Uint8Array): void;
  boardId?: number;
  flashSize?: number;
  blRev?: number;
  eraseMs?: number;
  /** Flip a bit in this byte of every programmed image (makes CRC verification fail). */
  corruptAt?: number;
  onReboot?(): void;
}

/**
 * The ArduPilot serial bootloader, byte for byte: GET_SYNC, GET_DEVICE, CHIP_ERASE,
 * PROG_MULTI, GET_CRC, REBOOT. Unknown bytes (e.g. MAVLink still arriving) are ignored.
 */
export class SimBootloader {
  readonly flash: Uint8Array;
  private addr = 0;
  private buf = new Uint8Array(0);
  rebooted = false;
  erased = false;

  constructor(private readonly opts: SimBootloaderOptions) {
    this.flash = new Uint8Array(opts.flashSize ?? 64 * 1024).fill(0xff);
  }

  /** Firmware image currently in flash, up to the last non-erased byte. */
  get programmedBytes(): number {
    let n = this.flash.length;
    while (n > 0 && this.flash[n - 1] === 0xff) n--;
    return n;
  }

  private reply(...b: number[]) {
    this.opts.send(Uint8Array.from(b));
  }
  private ok() {
    this.reply(BL.INSYNC, BL.OK);
  }

  receive(bytes: Uint8Array): void {
    const nb = new Uint8Array(this.buf.length + bytes.length);
    nb.set(this.buf);
    nb.set(bytes, this.buf.length);
    this.buf = nb;
    for (;;) {
      const used = this.step();
      if (used === 0) break;
      this.buf = this.buf.subarray(used);
    }
  }

  /** Handle one command at the start of the buffer; returns bytes consumed, 0 = need more. */
  private step(): number {
    const b = this.buf;
    if (!b.length) return 0;
    const need = (n: number) => b.length >= n;
    switch (b[0]) {
      case BL.GET_SYNC:
        if (!need(2)) return 0;
        if (b[1] === BL.EOC) this.ok();
        return 2;
      case BL.GET_DEVICE: {
        if (!need(3)) return 0;
        const values: Record<number, number> = {
          [INFO.BL_REV]: this.opts.blRev ?? 5, [INFO.BOARD_ID]: this.opts.boardId ?? 1043,
          [INFO.BOARD_REV]: 0, [INFO.FLASH_SIZE]: this.flash.length,
        };
        const v = values[b[1]];
        if (b[2] !== BL.EOC || v === undefined) {
          this.reply(BL.INSYNC, BL.INVALID);
          return 3;
        }
        const out = new Uint8Array(6);
        new DataView(out.buffer).setInt32(0, v, true);
        out[4] = BL.INSYNC;
        out[5] = BL.OK;
        this.opts.send(out);
        return 3;
      }
      case BL.CHIP_ERASE:
        if (!need(2)) return 0;
        setTimeout(() => {
          this.flash.fill(0xff);
          this.addr = 0;
          this.erased = true;
          this.ok();
        }, this.opts.eraseMs ?? 50);
        return 2;
      case BL.PROG_MULTI: {
        if (!need(2)) return 0;
        const len = b[1];
        if (!need(3 + len)) return 0;
        if (b[2 + len] !== BL.EOC || len % 4 || this.addr + len > this.flash.length) {
          this.reply(BL.INSYNC, BL.INVALID);
          return 3 + len;
        }
        this.flash.set(b.subarray(2, 2 + len), this.addr);
        const c = this.opts.corruptAt;
        if (c !== undefined && c >= this.addr && c < this.addr + len) this.flash[c] ^= 0x01;
        this.addr += len;
        this.ok();
        return 3 + len;
      }
      case BL.GET_CRC: {
        if (!need(2)) return 0;
        const out = new Uint8Array(6);
        // Same computation as the real bootloader: CRC over the whole flash area
        new DataView(out.buffer).setUint32(0, firmwareCrc(this.flash, this.flash.length), true);
        out[4] = BL.INSYNC;
        out[5] = BL.OK;
        this.opts.send(out);
        return 2;
      }
      case BL.REBOOT:
        if (!need(2)) return 0;
        this.ok();
        this.rebooted = true;
        setTimeout(() => this.opts.onReboot?.(), 10);
        return 2;
      default:
        return 1; // not a command: ignore (e.g. leftover MAVLink)
    }
  }
}
