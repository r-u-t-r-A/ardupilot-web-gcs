import type { Segment } from './ihex.ts';

/**
 * USB DFU 1.1 with ST's DfuSe extensions (AN3156), as used by the STM32 ROM bootloader
 * (USB 0483:DF11) to install firmware on boards that have no ArduPilot bootloader yet.
 * Behaviour follows dfu-util: erase the sectors the image covers, then per chunk set the
 * address pointer and DNLOAD it, polling GETSTATUS; finally "leave" to start the firmware.
 */
export const DFU_REQUEST = { DETACH: 0, DNLOAD: 1, UPLOAD: 2, GETSTATUS: 3, CLRSTATUS: 4, GETSTATE: 5, ABORT: 6 } as const;
export enum DfuState {
  appIDLE = 0, appDETACH = 1, dfuIDLE = 2, dfuDNLOAD_SYNC = 3, dfuDNBUSY = 4, dfuDNLOAD_IDLE = 5,
  dfuMANIFEST_SYNC = 6, dfuMANIFEST = 7, dfuMANIFEST_WAIT_RESET = 8, dfuUPLOAD_IDLE = 9, dfuERROR = 10,
}
const STATUS_NAMES = ['OK', 'errTARGET', 'errFILE', 'errWRITE', 'errERASE', 'errCHECK_ERASED', 'errPROG', 'errVERIFY', 'errADDRESS',
  'errNOTDONE', 'errFIRMWARE', 'errVENDOR', 'errUSBR', 'errPOR', 'errUNKNOWN', 'errSTALLEDPKT'];
const CMD_SET_ADDRESS = 0x21;
const CMD_ERASE = 0x41;

/** Control transfers to the DFU interface (WebUSB in the browser, a simulator in tests). */
export interface DfuTransport {
  out(request: number, value: number, data?: Uint8Array): Promise<void>;
  in(request: number, value: number, length: number): Promise<Uint8Array>;
}

export interface DfuStatus {
  status: number;
  pollTimeout: number;
  state: DfuState;
}

export interface FlashSector {
  address: number;
  size: number;
  erasable: boolean;
  writable: boolean;
}

export class DfuError extends Error {}

/**
 * DfuSe memory layout from the alternate setting's name, e.g.
 * "@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg" (F4) or "/0x08000000/16*128Kg" (H7).
 * The letter after the size is a bitmask: a=read, b=erase, d=write (g = all three).
 */
export function parseDfuseLayout(name: string): { name: string; sectors: FlashSector[] } {
  const m = name.match(/^@([^/]*)\/(.*)$/);
  if (!m) throw new DfuError(`Not a DfuSe memory layout: "${name}"`);
  const sectors: FlashSector[] = [];
  const parts = m[2].split('/');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    let address = parseInt(parts[i], 16);
    for (const group of parts[i + 1].split(',')) {
      const g = group.trim().match(/^(\d+)\*(\d+)\s*([BKM ]?)([a-g])$/i);
      if (!g) throw new DfuError(`Bad memory layout entry "${group}"`);
      const unit = g[3].toUpperCase() === 'K' ? 1024 : g[3].toUpperCase() === 'M' ? 1024 * 1024 : 1;
      const size = Number(g[2]) * unit;
      const props = g[4].charCodeAt(0) - 0x60; // a=1 ... g=7
      for (let n = 0; n < Number(g[1]); n++) {
        sectors.push({ address, size, erasable: (props & 2) !== 0, writable: (props & 4) !== 0 });
        address += size;
      }
    }
  }
  return { name: m[1].trim(), sectors };
}

export type DfuStep = 'erase' | 'write' | 'verify' | 'leave' | 'done';
export interface DfuProgress {
  step: DfuStep;
  done: number;
  total: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class DfuseDevice {
  constructor(
    private readonly t: DfuTransport,
    readonly sectors: FlashSector[],
    readonly transferSize = 2048,
    private readonly log: (s: string) => void = () => undefined,
  ) {}

  async getStatus(): Promise<DfuStatus> {
    const b = await this.t.in(DFU_REQUEST.GETSTATUS, 0, 6);
    return { status: b[0], pollTimeout: b[1] | (b[2] << 8) | (b[3] << 16), state: b[4] };
  }

  /** Get out of dfuERROR / an unfinished transfer into dfuIDLE. */
  async reset(): Promise<void> {
    let s = await this.getStatus();
    if (s.state === DfuState.dfuERROR) {
      await this.t.out(DFU_REQUEST.CLRSTATUS, 0);
      s = await this.getStatus();
    }
    if (s.state !== DfuState.dfuIDLE) {
      await this.t.out(DFU_REQUEST.ABORT, 0);
      s = await this.getStatus();
    }
    if (s.state !== DfuState.dfuIDLE) throw new DfuError(`Device is not idle (state ${DfuState[s.state] ?? s.state})`);
  }

  /** DNLOAD then poll GETSTATUS until the device is ready again (the command runs on the first GETSTATUS). */
  private async download(block: number, data: Uint8Array, expect = DfuState.dfuDNLOAD_IDLE): Promise<void> {
    await this.t.out(DFU_REQUEST.DNLOAD, block, data);
    for (let i = 0; i < 400; i++) {
      const s = await this.getStatus();
      if (s.status !== 0) throw new DfuError(`DFU error ${STATUS_NAMES[s.status] ?? s.status} (state ${DfuState[s.state] ?? s.state})`);
      if (s.state === expect || s.state === DfuState.dfuIDLE) return;
      if (s.state !== DfuState.dfuDNBUSY && s.state !== DfuState.dfuDNLOAD_SYNC) throw new DfuError(`Unexpected DFU state ${DfuState[s.state] ?? s.state}`);
      await sleep(s.pollTimeout);
    }
    throw new DfuError('Device stayed busy');
  }

  private command(cmd: number, address: number): Promise<void> {
    const d = new Uint8Array(5);
    d[0] = cmd;
    new DataView(d.buffer).setUint32(1, address >>> 0, true);
    return this.download(0, d);
  }

  /** Sectors overlapping any segment; refuses images outside writable flash. */
  sectorsFor(segments: Segment[]): FlashSector[] {
    const used = new Set<FlashSector>();
    for (const seg of segments) {
      const end = seg.address + seg.data.length;
      for (let a = seg.address; a < end; ) {
        const s = this.sectors.find((x) => a >= x.address && a < x.address + x.size);
        if (!s || !s.writable) throw new DfuError(`Address 0x${a.toString(16)} is outside the device's writable flash`);
        used.add(s);
        a = s.address + s.size;
      }
    }
    return [...used].sort((a, b) => a.address - b.address);
  }

  /** Compare flash with the image via DfuSe UPLOAD (address = pointer + (block - 2) * transferSize). */
  async verify(segments: Segment[], onProgress: (done: number) => void = () => undefined): Promise<void> {
    let checked = 0;
    for (const seg of segments) {
      await this.command(CMD_SET_ADDRESS, seg.address);
      await this.t.out(DFU_REQUEST.ABORT, 0); // UPLOAD needs dfuIDLE
      for (let o = 0, block = 2; o < seg.data.length; o += this.transferSize, block++) {
        const want = seg.data.subarray(o, Math.min(o + this.transferSize, seg.data.length));
        let got: Uint8Array;
        try {
          got = await this.t.in(DFU_REQUEST.UPLOAD, block, want.length);
        } catch {
          if (checked === 0) {
            this.log('Flash could not be read back (read-out protection?): verification skipped.');
            await this.reset();
            return;
          }
          throw new DfuError(`Reading back flash failed at 0x${(seg.address + o).toString(16)}`);
        }
        for (let i = 0; i < want.length; i++) {
          if (got[i] !== want[i]) throw new DfuError(`Verification failed at 0x${(seg.address + o + i).toString(16)}: wrote 0x${want[i].toString(16).padStart(2, '0')}, read 0x${(got[i] ?? 0).toString(16).padStart(2, '0')}`);
        }
        checked += want.length;
        onProgress(checked);
      }
      await this.t.out(DFU_REQUEST.ABORT, 0);
    }
  }

  async flash(segments: Segment[], onProgress: (p: DfuProgress) => void = () => undefined): Promise<void> {
    const erase = this.sectorsFor(segments);
    const total = segments.reduce((n, s) => n + s.data.length, 0);
    await this.reset();
    for (let i = 0; i < erase.length; i++) {
      onProgress({ step: 'erase', done: i, total: erase.length });
      if (erase[i].erasable) await this.command(CMD_ERASE, erase[i].address);
    }
    onProgress({ step: 'erase', done: erase.length, total: erase.length });
    let written = 0;
    for (const seg of segments) {
      for (let o = 0; o < seg.data.length; o += this.transferSize) {
        const chunk = seg.data.subarray(o, Math.min(o + this.transferSize, seg.data.length));
        // Erased flash is already 0xFF: "_with_bl.hex" images pad the gap after the bootloader with it
        if (chunk.some((b) => b !== 0xff)) {
          await this.command(CMD_SET_ADDRESS, seg.address + o);
          await this.download(2, chunk); // block 2 = write at the address pointer
        }
        written += chunk.length;
        onProgress({ step: 'write', done: written, total });
      }
    }
    // Read everything back (UPLOAD). Read-out protected chips refuse; that is not fatal.
    await this.verify(segments, (done) => onProgress({ step: 'verify', done, total }));
    // Leave DFU: point at the start of the image, then a zero-length DNLOAD (dfu-util ":leave")
    onProgress({ step: 'leave', done: total, total });
    await this.command(CMD_SET_ADDRESS, segments[0].address);
    await this.t.out(DFU_REQUEST.DNLOAD, 2, new Uint8Array(0));
    try {
      await this.getStatus(); // starts the manifestation; the device resets and may not answer
    } catch {
      /* expected: the board rebooted into the new firmware */
    }
    onProgress({ step: 'done', done: total, total });
  }
}
