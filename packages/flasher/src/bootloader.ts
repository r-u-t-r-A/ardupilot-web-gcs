import type { Apj } from './apj.ts';
import { ByteQueue, TimeoutError } from './bytequeue.ts';
import { firmwareCrc } from './crc.ts';

/**
 * ArduPilot / PX4 serial bootloader protocol.
 * Port of Mission Planner's ExtLibs/px4uploader/Uploader.cs (itself a port of uploader.py).
 */
export const BL = {
  // replies
  OK: 0x10, FAILED: 0x11, INSYNC: 0x12, INVALID: 0x13, BAD_SILICON_REV: 0x14,
  // commands
  EOC: 0x20, GET_SYNC: 0x21, GET_DEVICE: 0x22, CHIP_ERASE: 0x23, PROG_MULTI: 0x27, GET_CRC: 0x29,
  GET_CHIP: 0x2c, REBOOT: 0x30,
} as const;
export const INFO = { BL_REV: 1, BOARD_ID: 2, BOARD_REV: 3, FLASH_SIZE: 4, EXTF_SIZE: 6 } as const;

const BL_REV_MIN = 2;
const BL_REV_MAX = 20;
/** Bytes per PROG_MULTI: protocol maximum is 255, must be a multiple of 4. */
export const PROG_MULTI_MAX = 252;

export interface BoardInfo {
  blRev: number;
  boardId: number;
  boardRev: number;
  flashSize: number;
}

export type FlashStep = 'sync' | 'identify' | 'erase' | 'program' | 'verify' | 'reboot' | 'done';
export interface FlashProgress {
  step: FlashStep;
  /** 0-1 within the step, when known. */
  fraction?: number;
}

/** Raw byte link to the bootloader (a serial port, or a WebSocket bridge to one). */
export interface ByteLink {
  write(data: Uint8Array): Promise<void>;
}

export class BootloaderError extends Error {}

export class Bootloader {
  readonly rx = new ByteQueue();

  constructor(
    private readonly link: ByteLink,
    private readonly log: (s: string) => void = () => undefined,
  ) {}

  /** Feed bytes received from the port. */
  receive(chunk: Uint8Array): void {
    this.rx.push(chunk);
  }

  private send(...bytes: (number | Uint8Array)[]): Promise<void> {
    const parts = bytes.map((b) => (typeof b === 'number' ? Uint8Array.of(b) : b));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return this.link.write(out);
  }

  /** INSYNC followed by OK, or an error naming what the bootloader said instead. */
  private async getSync(timeoutMs = 1000): Promise<void> {
    const [a] = await this.rx.read(1, timeoutMs);
    if (a !== BL.INSYNC) throw new BootloaderError(`unexpected 0x${a.toString(16)} instead of INSYNC`);
    const [b] = await this.rx.read(1, timeoutMs);
    if (b === BL.INVALID) throw new BootloaderError('bootloader reports INVALID OPERATION');
    if (b === BL.FAILED) throw new BootloaderError('bootloader reports OPERATION FAILED');
    if (b !== BL.OK) throw new BootloaderError(`unexpected 0x${b.toString(16)} instead of OK`);
  }

  /**
   * Get in sync. The port may hold MAVLink from the application or bootloader banners,
   * so discard input and retry until INSYNC/OK or the deadline.
   */
  async sync(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      this.rx.discard();
      await this.send(BL.GET_SYNC, BL.EOC);
      try {
        await this.getSync(300);
        return;
      } catch (e) {
        lastError = e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    throw new BootloaderError(`No reply from the bootloader (${lastError instanceof Error ? lastError.message : 'timeout'})`);
  }

  private async getInfo(param: number): Promise<number> {
    await this.send(BL.GET_DEVICE, param, BL.EOC);
    const v = await this.rx.read(4, 1000);
    await this.getSync();
    return new DataView(v.buffer, v.byteOffset, 4).getInt32(0, true);
  }

  async identify(syncTimeoutMs = 5000): Promise<BoardInfo> {
    await this.sync(syncTimeoutMs);
    const blRev = await this.getInfo(INFO.BL_REV);
    if (blRev < BL_REV_MIN || blRev > BL_REV_MAX) throw new BootloaderError(`Unsupported bootloader protocol revision ${blRev}`);
    const info: BoardInfo = {
      blRev,
      boardId: await this.getInfo(INFO.BOARD_ID),
      boardRev: await this.getInfo(INFO.BOARD_REV),
      flashSize: await this.getInfo(INFO.FLASH_SIZE),
    };
    this.log(`Found board id ${info.boardId} rev ${info.boardRev}, bootloader rev ${blRev}, flash ${info.flashSize} bytes`);
    return info;
  }

  async erase(): Promise<void> {
    await this.sync();
    // Bootloader quirk (Uploader.cs): it must see a sync and a GET_DEVICE before erasing
    await this.getInfo(INFO.BL_REV);
    await this.send(BL.CHIP_ERASE, BL.EOC);
    await this.getSync(30_000); // erasing 2 MB of H7 flash can take ~20 s
  }

  async program(image: Uint8Array, onProgress?: (fraction: number) => void): Promise<void> {
    for (let o = 0; o < image.length; o += PROG_MULTI_MAX) {
      const chunk = image.subarray(o, Math.min(o + PROG_MULTI_MAX, image.length));
      await this.send(BL.PROG_MULTI, chunk.length, chunk, BL.EOC);
      await this.getSync();
      onProgress?.(Math.min(1, (o + chunk.length) / image.length));
    }
  }

  /** CRC of the whole flash area, computed by the bootloader. */
  async getCrc(): Promise<number> {
    await this.send(BL.GET_CRC, BL.EOC);
    const v = await this.rx.read(4, 10_000);
    await this.getSync();
    return new DataView(v.buffer, v.byteOffset, 4).getUint32(0, true);
  }

  async reboot(): Promise<void> {
    await this.send(BL.REBOOT, BL.EOC).catch(() => undefined); // the port may vanish immediately
  }

  /**
   * Full upload as Mission Planner does it: identify, check the firmware suits the board,
   * erase, program, verify by CRC, reboot. Throws without erasing if the firmware is wrong.
   */
  async flash(fw: Apj, onProgress: (p: FlashProgress) => void = () => undefined, syncTimeoutMs = 5000): Promise<BoardInfo> {
    onProgress({ step: 'sync' });
    onProgress({ step: 'identify' });
    const info = await this.identify(syncTimeoutMs);
    if (info.boardId !== fw.boardId && !(info.boardId === 33 && fw.boardId === 9)) {
      throw new BootloaderError(`This firmware is for board id ${fw.boardId}, but the connected board is id ${info.boardId}. Nothing was changed.`);
    }
    if (info.flashSize && fw.imageSize > info.flashSize) {
      throw new BootloaderError(`Firmware (${fw.imageSize} bytes) is larger than the board's flash (${info.flashSize} bytes). Nothing was changed.`);
    }
    if (fw.extfImageSize > 0) {
      throw new BootloaderError('This firmware has an external-flash image, which this flasher does not support yet. Nothing was changed.');
    }
    if (info.blRev < 3) throw new BootloaderError(`Bootloader revision ${info.blRev} can't verify by CRC; not supported. Nothing was changed.`);

    onProgress({ step: 'erase' });
    this.log('Erasing…');
    await this.erase();

    onProgress({ step: 'program', fraction: 0 });
    this.log(`Programming ${fw.image.length} bytes…`);
    await this.program(fw.image, (fraction) => onProgress({ step: 'program', fraction }));

    onProgress({ step: 'verify' });
    const expected = firmwareCrc(fw.image, info.flashSize);
    const reported = await this.getCrc();
    this.log(`CRC expected 0x${expected.toString(16)}, board 0x${reported.toString(16)}`);
    if (reported !== expected) {
      throw new BootloaderError('Verification failed: the board CRC does not match the firmware. Flash again before rebooting.');
    }

    onProgress({ step: 'reboot' });
    await this.reboot();
    onProgress({ step: 'done' });
    return info;
  }
}

export { TimeoutError };
