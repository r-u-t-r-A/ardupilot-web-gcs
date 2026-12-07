import { DFU_REQUEST, DfuState, parseDfuseLayout, type DfuTransport, type FlashSector } from '@gcs/flasher';

export interface SimDfuOptions {
  /** DfuSe layout string; default: STM32F427 1 MB ("@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg"). */
  layout?: string;
  transferSize?: number;
  /** Refuse to erase this sector address (errERASE) to test failures. */
  failEraseAt?: number;
  /** Flash a corrupted byte at this address (to test verification). */
  corruptAt?: number;
  /** Read-out protection: UPLOAD is refused. */
  readProtected?: boolean;
}

const ERR = { OK: 0, errTARGET: 1, errWRITE: 3, errERASE: 4, errPROG: 6, errADDRESS: 8, errSTALLEDPKT: 15 };

/**
 * The STM32 ROM DFU bootloader (USB 0483:DF11) as AN3156 describes it: a DNLOAD is executed
 * on the following GETSTATUS (state dfuDNBUSY with a poll timeout), then dfuDNLOAD_IDLE.
 * Flash behaves like flash: writes only succeed over erased (0xFF) bytes.
 */
export class SimDfuDevice implements DfuTransport {
  readonly layout: string;
  readonly sectors: FlashSector[];
  readonly flash: Uint8Array;
  readonly base: number;
  readonly transferSize: number;
  state = DfuState.dfuIDLE;
  status = ERR.OK;
  pointer = 0;
  erased: number[] = [];
  /** True once the device "left" DFU and reset into the application. */
  left = false;
  private pending?: { block: number; data: Uint8Array };
  readonly readProtected: boolean;

  constructor(private readonly opts: SimDfuOptions = {}) {
    this.layout = opts.layout ?? '@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg';
    this.sectors = parseDfuseLayout(this.layout).sectors;
    this.base = this.sectors[0].address;
    const end = this.sectors.at(-1)!.address + this.sectors.at(-1)!.size;
    this.flash = new Uint8Array(end - this.base).fill(0x5a); // old firmware: not erased
    this.transferSize = opts.transferSize ?? 2048;
    this.readProtected = !!opts.readProtected;
  }

  private error(code: number) {
    this.status = code;
    this.state = DfuState.dfuERROR;
  }

  async out(request: number, value: number, data = new Uint8Array(0)): Promise<void> {
    if (this.left) throw new Error('device disconnected');
    switch (request) {
      case DFU_REQUEST.DNLOAD:
        if (this.state !== DfuState.dfuIDLE && this.state !== DfuState.dfuDNLOAD_IDLE) return this.error(ERR.errSTALLEDPKT);
        this.pending = { block: value, data: data.slice() };
        this.state = DfuState.dfuDNLOAD_SYNC;
        return;
      case DFU_REQUEST.CLRSTATUS:
        this.status = ERR.OK;
        this.state = DfuState.dfuIDLE;
        return;
      case DFU_REQUEST.ABORT:
        this.pending = undefined;
        this.state = DfuState.dfuIDLE;
        return;
    }
  }

  async in(request: number, _value: number, length: number): Promise<Uint8Array> {
    if (this.left) throw new Error('device disconnected');
    if (request === DFU_REQUEST.GETSTATE) return Uint8Array.of(this.state);
    if (request === DFU_REQUEST.UPLOAD) {
      if (this.state !== DfuState.dfuIDLE && this.state !== DfuState.dfuUPLOAD_IDLE) {
        this.error(ERR.errSTALLEDPKT);
        throw new Error('stall');
      }
      if (this.readProtected) {
        this.error(ERR.errTARGET);
        throw new Error('stall');
      }
      this.state = DfuState.dfuUPLOAD_IDLE;
      const addr = this.pointer + (_value - 2) * this.transferSize;
      return this.read(addr, Math.min(length, this.base + this.flash.length - addr));
    }
    if (request !== DFU_REQUEST.GETSTATUS) return new Uint8Array(length);
    let poll = 0;
    if (this.state === DfuState.dfuDNLOAD_SYNC && this.pending) {
      poll = this.execute(this.pending);
      this.pending = undefined;
      const after = this.state as DfuState; // execute() changed it
      if (after === DfuState.dfuMANIFEST_SYNC) {
        // Manifestation: the ROM bootloader jumps to the application and the USB device goes away
        this.left = true;
        return Uint8Array.of(ERR.OK, 0, 0, 0, DfuState.dfuMANIFEST, 0);
      }
      if (after === DfuState.dfuDNLOAD_SYNC) this.state = DfuState.dfuDNBUSY;
    } else if (this.state === DfuState.dfuDNBUSY) {
      this.state = DfuState.dfuDNLOAD_IDLE;
    }
    return Uint8Array.of(this.status, poll & 0xff, (poll >> 8) & 0xff, 0, this.state, 0);
  }

  /** Returns the poll timeout (ms) for the operation. */
  private execute({ block, data }: { block: number; data: Uint8Array }): number {
    if (block === 0) {
      if (data.length === 0) return 0;
      const addr = data.length >= 5 ? new DataView(data.buffer, data.byteOffset).getUint32(1, true) : -1;
      if (data[0] === 0x21) {
        this.pointer = addr;
        return 0;
      }
      if (data[0] === 0x41) {
        if (data.length === 1) { // mass erase
          this.flash.fill(0xff);
          return 50;
        }
        const s = this.sectors.find((x) => x.address === addr);
        if (!s) return this.error(ERR.errTARGET), 0;
        if (addr === this.opts.failEraseAt) return this.error(ERR.errERASE), 0;
        this.flash.fill(0xff, s.address - this.base, s.address - this.base + s.size);
        this.erased.push(addr);
        return 20;
      }
      return this.error(ERR.errTARGET), 0;
    }
    if (block >= 2) {
      if (data.length === 0) {
        // zero-length download after SET_ADDRESS = leave DFU
        this.state = DfuState.dfuMANIFEST_SYNC;
        return 0;
      }
      const addr = this.pointer + (block - 2) * this.transferSize;
      const o = addr - this.base;
      if (o < 0 || o + data.length > this.flash.length) return this.error(ERR.errADDRESS), 0;
      for (let i = 0; i < data.length; i++) if (this.flash[o + i] !== 0xff) return this.error(ERR.errPROG), 0;
      this.flash.set(data, o);
      const bad = this.opts.corruptAt;
      if (bad !== undefined && bad >= addr && bad < addr + data.length) this.flash[bad - this.base] ^= 0x01;
      return 5;
    }
    return this.error(ERR.errTARGET), 0;
  }

  /** Read back flash for checks. */
  read(address: number, length: number): Uint8Array {
    return this.flash.slice(address - this.base, address - this.base + length);
  }
}
