import { describe, expect, it } from 'vitest';
import { SimDfuDevice } from '@gcs/mock-vehicle';
import { decodeStringDescriptor, DfuError, DfuseDevice, findAppDescriptor, HexError, parseConfigDescriptor, parseDfuseLayout, parseIntelHex } from '../src/index.ts';

/** Build an Intel HEX file the way ArduPilot's tools emit them (16-byte records, 04 records per 64K). */
function toHex(address: number, data: Uint8Array): string {
  const lines: string[] = [];
  const rec = (type: number, addr16: number, bytes: number[]) => {
    const all = [bytes.length, addr16 >> 8, addr16 & 0xff, type, ...bytes];
    const sum = (0x100 - (all.reduce((a, b) => a + b, 0) & 0xff)) & 0xff;
    lines.push(':' + [...all, sum].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(''));
  };
  let upper = -1;
  for (let o = 0; o < data.length; o += 16) {
    const a = address + o;
    if (a >>> 16 !== upper) {
      upper = a >>> 16;
      rec(0x04, 0, [upper >> 8, upper & 0xff]);
    }
    rec(0x00, a & 0xffff, [...data.subarray(o, o + 16)]);
  }
  rec(0x05, 0, [0x08, 0x00, 0x01, 0xc5]); // start address: ignored
  rec(0x01, 0, []);
  return lines.join('\r\n') + '\r\n';
}
const image = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 1) & 0xff);

describe('Intel HEX', () => {
  it('parses data across 64K boundaries into contiguous segments', () => {
    const data = image(70_000);
    const segs = parseIntelHex(toHex(0x08000000, data));
    expect(segs).toHaveLength(1);
    expect(segs[0].address).toBe(0x08000000);
    expect([...segs[0].data]).toEqual([...data]);
  });
  it('keeps separate regions apart', () => {
    const text = toHex(0x08000000, image(32)).replace(/:00000001FF\r\n$/, '') + toHex(0x08004000, image(16));
    const segs = parseIntelHex(text);
    expect(segs.map((s) => [s.address, s.data.length])).toEqual([[0x08000000, 32], [0x08004000, 16]]);
  });
  it('rejects checksum errors and truncated files', () => {
    const good = toHex(0x08000000, image(64));
    expect(() => parseIntelHex(good.replace(/^(:10000000)(.)/m, (_, a, b) => a + (b === '0' ? '1' : '0')))).toThrow(/checksum/);
    expect(() => parseIntelHex(good.replace(':00000001FF', ''))).toThrow(HexError);
    expect(() => parseIntelHex('hello')).toThrow(/not an Intel HEX record/);
  });
});

describe('DfuSe layout', () => {
  it('parses STM32F4 and H7 layouts', () => {
    const f4 = parseDfuseLayout('@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg');
    expect(f4.name).toBe('Internal Flash');
    expect(f4.sectors).toHaveLength(12);
    expect(f4.sectors[4]).toEqual({ address: 0x08010000, size: 65536, erasable: true, writable: true });
    expect(f4.sectors.at(-1)!.address + f4.sectors.at(-1)!.size).toBe(0x08100000); // 1 MB
    const h7 = parseDfuseLayout('@Internal Flash   /0x08000000/16*128Kg');
    expect(h7.sectors).toHaveLength(16);
    // 'e' = readable + writable, not erasable; 'a' = read-only
    expect(parseDfuseLayout('@Option Bytes  /0x5200201C/01*128 e').sectors[0]).toMatchObject({ size: 128, writable: true, erasable: false });
    expect(parseDfuseLayout('@OTP Memory /0x1FF0F000/01*1024 a').sectors[0]).toMatchObject({ size: 1024, writable: false, erasable: false });
  });
});

describe('DFU flashing against a simulated STM32 ROM bootloader', () => {
  it('erases only the sectors the image covers, writes, verifies by read-back, and leaves', async () => {
    const sim = new SimDfuDevice();
    const dev = new DfuseDevice(sim, sim.sectors, sim.transferSize);
    const data = image(100_000); // 16K+16K+16K+16K+64K... covers sectors 0-4
    const steps: string[] = [];
    await dev.flash(parseIntelHex(toHex(0x08000000, data)), (p) => steps.push(p.step));
    expect(sim.erased).toEqual([0x08000000, 0x08004000, 0x08008000, 0x0800c000, 0x08010000]);
    expect([...sim.read(0x08000000, data.length)]).toEqual([...data]);
    expect([...sim.read(0x08000000 + data.length, 16)]).toEqual(Array(16).fill(0xff)); // rest of sector 4 erased
    expect([...sim.read(0x08020000, 4)]).toEqual([0x5a, 0x5a, 0x5a, 0x5a]); // sector 5 untouched
    expect([...new Set(steps)]).toEqual(['erase', 'write', 'verify', 'leave', 'done']);
    expect(sim.left).toBe(true);
  });

  it('recovers a device left in dfuERROR before starting', async () => {
    const sim = new SimDfuDevice();
    await sim.out(1, 0, Uint8Array.of(0x99)); // garbage command
    await sim.in(3, 0, 6); // -> dfuERROR
    expect(sim.state).toBe(10);
    await new DfuseDevice(sim, sim.sectors).flash(parseIntelHex(toHex(0x08000000, image(100))));
    expect(sim.left).toBe(true);
  });

  it('verification catches a byte that did not program correctly, and does not start the firmware', async () => {
    const sim = new SimDfuDevice({ corruptAt: 0x08004321 });
    await expect(new DfuseDevice(sim, sim.sectors).flash(parseIntelHex(toHex(0x08000000, image(40_000))))).rejects.toThrow(/Verification failed at 0x8004321/);
    expect(sim.left).toBe(false);
  });

  it('skips verification on read-protected chips', async () => {
    const sim = new SimDfuDevice({ readProtected: true });
    const log: string[] = [];
    await new DfuseDevice(sim, sim.sectors, 2048, (s) => log.push(s)).flash(parseIntelHex(toHex(0x08000000, image(5000))));
    expect(sim.left).toBe(true);
    expect(log.join('\n')).toMatch(/could not be read back/);
  });

  it('reports erase failures and images that do not fit', async () => {
    const sim = new SimDfuDevice({ failEraseAt: 0x08004000 });
    await expect(new DfuseDevice(sim, sim.sectors).flash(parseIntelHex(toHex(0x08000000, image(40_000))))).rejects.toThrow(/errERASE/);
    const small = new SimDfuDevice({ layout: '@Internal Flash  /0x08000000/02*016Kg' });
    await expect(new DfuseDevice(small, small.sectors).flash(parseIntelHex(toHex(0x08000000, image(40_000))))).rejects.toThrow(DfuError);
    await expect(new DfuseDevice(small, small.sectors).flash(parseIntelHex(toHex(0x08000000, image(40_000))))).rejects.toThrow(/outside the device's writable flash/);
  });
});

describe('ArduPilot app descriptor', () => {
  /** Bootloader (with the signature as a constant) + padding + app with a real descriptor. */
  function withBl(boardId: number) {
    const img = new Uint8Array(0x8000 + 4096).fill(0xff);
    img.set([0x40, 0xa2, 0xe4, 0xf1, 0x64, 0x68, 0x91, 0x06, 1, 2, 3, 4, 5, 6, 7, 8, 7, 0, 0, 0], 0x200); // bootloader's constant
    const d = new DataView(img.buffer);
    const at = 0x8000 + 0x370;
    img.set([0x40, 0xa2, 0xe4, 0xf1, 0x64, 0x68, 0x91, 0x06], at);
    d.setUint32(at + 16, 4096, true); // image_size: the app runs to the end of the file
    d.setUint32(at + 20, 0xcafe1234, true);
    d.setUint16(at + 26, boardId, true);
    return parseIntelHex(toHex(0x08000000, img));
  }
  it('finds the application descriptor, not the bootloader constant', () => {
    expect(findAppDescriptor(withBl(1043))).toMatchObject({ boardId: 1043, imageSize: 4096, appStart: 0x08008000, address: 0x08008370, signed: false, gitHash: 'cafe1234' });
  });
  it('returns nothing when there is no descriptor', () => {
    expect(findAppDescriptor(parseIntelHex(toHex(0x08000000, image(4096))))).toBeUndefined();
  });
  it('USB descriptors: DFU functional descriptor and interface names', () => {
    // config(9) + interface alt0(9) + interface alt1(9) + DFU functional(9)
    const cfg = Uint8Array.of(9, 2, 36, 0, 1, 1, 0, 0xc0, 50, 9, 4, 0, 0, 0, 0xfe, 1, 2, 4, 9, 4, 0, 1, 0, 0xfe, 1, 2, 5, 9, 0x21, 0x0b, 0xff, 0, 0x00, 0x08, 0x1a, 0x01);
    const c = parseConfigDescriptor(cfg);
    expect(c.interfaces.map((i) => [i.alternate, i.iInterface])).toEqual([[0, 4], [1, 5]]);
    expect(c.transferSize).toBe(2048);
    expect(c.dfuVersion).toBe(0x011a);
    const name = '@Internal Flash  /0x08000000/04*016Kg';
    const sd = new Uint8Array(2 + name.length * 2);
    sd[0] = sd.length;
    sd[1] = 3;
    [...name].forEach((ch, i) => (sd[2 + i * 2] = ch.charCodeAt(0)));
    expect(decodeStringDescriptor(sd)).toBe(name);
  });
});
