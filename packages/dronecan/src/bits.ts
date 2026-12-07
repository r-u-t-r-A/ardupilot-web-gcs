/**
 * DroneCAN (UAVCAN v0) bit-level serialization, matching libcanard's canardEncodeScalar /
 * canardDecodeScalar: values are little-endian, the stream is filled MSB-first, and a
 * partial last byte is left-aligned before copying.
 */
export class BitWriter {
  private buf = new Uint8Array(64);
  bit = 0;

  private ensure(bits: number) {
    const need = Math.ceil((this.bit + bits) / 8);
    if (need > this.buf.length) {
      const nb = new Uint8Array(Math.max(need, this.buf.length * 2));
      nb.set(this.buf);
      this.buf = nb;
    }
  }

  /** Copy `len` bits, MSB-first, from `src`. */
  private copy(src: Uint8Array, len: number) {
    this.ensure(len);
    for (let k = 0; k < len; k++) {
      if ((src[k >> 3] >> (7 - (k & 7))) & 1) this.buf[this.bit >> 3] |= 1 << (7 - (this.bit & 7));
      this.bit++;
    }
  }

  uint(value: number | bigint, len: number): this {
    const v = BigInt.asUintN(len, BigInt(value));
    const n = Math.ceil(len / 8);
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = Number((v >> BigInt(8 * i)) & 0xffn);
    if (len % 8) b[n - 1] = (b[n - 1] << (8 - (len % 8))) & 0xff;
    this.copy(b, len);
    return this;
  }
  int(value: number | bigint, len: number): this {
    return this.uint(BigInt.asUintN(len, BigInt(value)), len);
  }
  f32(value: number): this {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setFloat32(0, value, true);
    return this.uint(dv.getUint32(0, true), 32);
  }
  bool(b: boolean | number): this {
    return this.uint(b ? 1 : 0, 1);
  }
  pad(len: number): this {
    this.ensure(len);
    this.bit += len;
    return this;
  }
  bytes(data: ArrayLike<number>): this {
    for (let i = 0; i < data.length; i++) this.uint(data[i], 8);
    return this;
  }
  /** Dynamic array uint8[<=max]: length prefix of ceil(log2(max+1)) bits, unless it is the tail array. */
  dynBytes(data: ArrayLike<number>, max: number, tail: boolean): this {
    if (data.length > max) throw new RangeError(`array of ${data.length} exceeds ${max}`);
    if (!tail) this.uint(data.length, lengthBits(max));
    return this.bytes(data);
  }

  result(): Uint8Array {
    return this.buf.slice(0, Math.ceil(this.bit / 8));
  }
}

export class BitReader {
  bit = 0;
  constructor(private readonly buf: Uint8Array) {}

  get remainingBits(): number {
    return this.buf.length * 8 - this.bit;
  }

  private readRaw(len: number): Uint8Array {
    const n = Math.ceil(len / 8);
    const out = new Uint8Array(n);
    for (let k = 0; k < len; k++) {
      const bit = this.bit < this.buf.length * 8 ? (this.buf[this.bit >> 3] >> (7 - (this.bit & 7))) & 1 : 0;
      if (bit) out[k >> 3] |= 1 << (7 - (k & 7));
      this.bit++;
    }
    if (len % 8) out[n - 1] >>= 8 - (len % 8);
    return out;
  }

  ubig(len: number): bigint {
    const b = this.readRaw(len);
    let v = 0n;
    for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
    return v;
  }
  uint(len: number): number {
    return Number(this.ubig(len));
  }
  ibig(len: number): bigint {
    return BigInt.asIntN(len, this.ubig(len));
  }
  int(len: number): number {
    return Number(this.ibig(len));
  }
  f32(): number {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setUint32(0, this.uint(32), true);
    return dv.getFloat32(0, true);
  }
  bool(): boolean {
    return this.uint(1) === 1;
  }
  pad(len: number): this {
    this.bit += len;
    return this;
  }
  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.uint(8);
    return out;
  }
  dynBytes(max: number, tail: boolean): Uint8Array {
    const n = tail ? Math.min(max, Math.floor(this.remainingBits / 8)) : this.uint(lengthBits(max));
    return this.bytes(Math.min(n, max));
  }
}

/** Bits in a dynamic array length prefix: ceil(log2(max + 1)). */
export const lengthBits = (max: number) => Math.ceil(Math.log2(max + 1));
