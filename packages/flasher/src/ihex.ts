/**
 * Intel HEX (the "_with_bl.hex" images ArduPilot publishes for DFU: bootloader + firmware).
 * Records: 00 data, 01 end, 02 extended segment address, 04 extended linear address;
 * 03/05 (start address) are ignored. Every record's checksum is verified.
 */
export interface Segment {
  address: number;
  data: Uint8Array;
}

export class HexError extends Error {}

export function parseIntelHex(text: string): Segment[] {
  let base = 0;
  const chunks: { address: number; data: Uint8Array }[] = [];
  let ended = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || ended) return;
    if (line[0] !== ':' || line.length < 11 || (line.length - 1) % 2) throw new HexError(`Line ${i + 1}: not an Intel HEX record`);
    const bytes = Uint8Array.from(line.slice(1).match(/../g)!.map((h) => parseInt(h, 16)));
    if (bytes.some((b) => Number.isNaN(b))) throw new HexError(`Line ${i + 1}: bad hex digits`);
    const len = bytes[0];
    if (bytes.length !== len + 5) throw new HexError(`Line ${i + 1}: length mismatch`);
    if (bytes.reduce((s, b) => (s + b) & 0xff, 0) !== 0) throw new HexError(`Line ${i + 1}: checksum error`);
    const offset = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];
    const data = bytes.subarray(4, 4 + len);
    switch (type) {
      case 0x00: chunks.push({ address: base + offset, data: data.slice() }); break;
      case 0x01: ended = true; break;
      case 0x02: base = ((data[0] << 8) | data[1]) * 16; break;
      case 0x04: base = ((data[0] << 8) | data[1]) * 0x10000; break;
      case 0x03: case 0x05: break;
      default: throw new HexError(`Line ${i + 1}: unknown record type ${type}`);
    }
  });
  if (!ended) throw new HexError('Truncated file: no end-of-file record');
  // Merge contiguous chunks into segments
  chunks.sort((a, b) => a.address - b.address);
  const segments: Segment[] = [];
  let cur: { address: number; parts: Uint8Array[]; end: number } | undefined;
  for (const c of chunks) {
    if (cur && c.address === cur.end) {
      cur.parts.push(c.data);
      cur.end += c.data.length;
      continue;
    }
    if (cur && c.address < cur.end) throw new HexError(`Overlapping data at 0x${c.address.toString(16)}`);
    if (cur) segments.push({ address: cur.address, data: concat(cur.parts) });
    cur = { address: c.address, parts: [c.data], end: c.address + c.data.length };
  }
  if (cur) segments.push({ address: cur.address, data: concat(cur.parts) });
  return segments;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
