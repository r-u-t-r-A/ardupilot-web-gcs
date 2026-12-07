/** SLIP framing (RFC 1055) as the Espressif ROM bootloader uses it: 0xC0 delimits frames. */
export function slipEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [0xc0];
  for (const b of data) {
    if (b === 0xc0) out.push(0xdb, 0xdc);
    else if (b === 0xdb) out.push(0xdb, 0xdd);
    else out.push(b);
  }
  out.push(0xc0);
  return Uint8Array.from(out);
}

/** Feeds bytes in, emits complete frames. Bytes outside frames (boot messages) are dropped. */
export class SlipDecoder {
  private buf: number[] = [];
  private inFrame = false;
  private escape = false;

  constructor(private readonly onFrame: (f: Uint8Array) => void) {}

  push(chunk: Uint8Array): void {
    for (const b of chunk) {
      if (b === 0xc0) {
        if (this.inFrame && this.buf.length) this.onFrame(Uint8Array.from(this.buf));
        this.buf = [];
        this.inFrame = true;
        this.escape = false;
        continue;
      }
      if (!this.inFrame) continue;
      if (this.escape) {
        this.buf.push(b === 0xdc ? 0xc0 : b === 0xdd ? 0xdb : b);
        this.escape = false;
      } else if (b === 0xdb) {
        this.escape = true;
      } else {
        this.buf.push(b);
      }
      if (this.buf.length > 64 * 1024) {
        this.buf = []; // garbage (e.g. a boot log with a stray 0xC0): resynchronise
        this.inFrame = false;
      }
    }
  }
}
