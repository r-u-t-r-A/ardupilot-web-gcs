import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SimEspRom } from '@gcs/mock-vehicle';
import { classifyEspImage, EspImageError, EspLoader, flashSizeFor, md5, planEspImages, resolveEspImages, SlipDecoder, slipEncode, toHex, ESP_CHIPS, type EspIo } from '../src/index.ts';

const pseudo = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => ((i * 2654435761 + seed) >>> 13) & 0xff);
/** An ESP app/bootloader image header: magic 0xE9 ... chip_id at offset 12. */
function espImage(n: number, chipId: number, seed = 1) {
  const d = pseudo(n, seed);
  d[0] = 0xe9;
  d[12] = chipId & 0xff;
  d[13] = chipId >> 8;
  return d;
}
const partitionTable = () => {
  const d = new Uint8Array(0xc00).fill(0xff);
  d.set([0xaa, 0x50, 0x01, 0x02], 0);
  return d;
};

function wire(opts: Partial<ConstructorParameters<typeof SimEspRom>[0]> = {}, io: Partial<EspIo> = {}) {
  let loader!: EspLoader;
  const sim = new SimEspRom({ send: (b) => loader.receive(b), enforceBaud: true, ...opts });
  const log: string[] = [];
  const full: EspIo = {
    write: async (d) => queueMicrotask(() => sim.receive(d)),
    setSignals: async (s) => sim.setSignals(s),
    setBaud: async (b) => void (sim.hostBaud = b),
    ...io,
  };
  loader = new EspLoader(full, (s) => log.push(s));
  return { sim, loader, log };
}

describe('ESP building blocks', () => {
  it('MD5 matches node:crypto for many lengths (padding edge cases)', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 70_001]) {
      const d = pseudo(n, n);
      expect(toHex(md5(d))).toBe(createHash('md5').update(d).digest('hex'));
    }
  });
  it('SLIP round-trips escapes and ignores noise between frames', () => {
    const frames: Uint8Array[] = [];
    const dec = new SlipDecoder((f) => frames.push(f));
    const payload = Uint8Array.of(1, 0xc0, 2, 0xdb, 3);
    expect([...slipEncode(payload)]).toEqual([0xc0, 1, 0xdb, 0xdc, 2, 0xdb, 0xdd, 3, 0xc0]);
    dec.push(new TextEncoder().encode('ets Jul 29 2019\r\nwaiting for download\r\n'));
    const enc = slipEncode(payload);
    dec.push(enc.subarray(0, 4));
    dec.push(enc.subarray(4));
    expect(frames.map((f) => [...f])).toEqual([[...payload]]);
  });
  it('classifies files and plans offsets, including from flasher_args.json', () => {
    expect(classifyEspImage('build/bootloader/bootloader.bin', espImage(20_000, 0))).toMatchObject({ role: 'bootloader', chipId: 0 });
    expect(classifyEspImage('bootloader.bin', espImage(20_000, 0)).offset).toBeUndefined();
    expect(classifyEspImage('partition-table.bin', partitionTable())).toMatchObject({ role: 'partitions', offset: 0x8000 });
    expect(classifyEspImage('arduplane.bin', espImage(900_000, 9))).toMatchObject({ role: 'app', offset: 0x10000, chipId: 9 });
    const merged = new Uint8Array(0x20000).fill(0xff);
    merged.set(espImage(0x6000, 0), 0x1000);
    merged.set(partitionTable(), 0x8000);
    expect(classifyEspImage('merged.bin', merged)).toMatchObject({ role: 'merged', offset: 0, chipId: 0 });
    const args = { flash_files: { '0x1000': 'bootloader/bootloader.bin', '0x8000': 'partition_table/partition-table.bin', '0x20000': 'ardupilot.bin' }, extra_esptool_args: { chip: 'esp32' } };
    const plan = planEspImages([
      { name: 'ardupilot.bin', data: espImage(100_000, 0) },
      { name: 'flasher_args.json', data: new TextEncoder().encode(JSON.stringify(args)) },
      { name: 'bootloader.bin', data: espImage(20_000, 0) },
      { name: 'partition-table.bin', data: partitionTable() },
    ]);
    expect(plan.chip).toBe('esp32');
    expect(plan.images.map((i) => [i.name, i.offset])).toEqual([['bootloader.bin', 0x1000], ['partition-table.bin', 0x8000], ['ardupilot.bin', 0x20000]]);
  });
  it('refuses images for another chip, overlaps, a misplaced bootloader and odd offsets', () => {
    const [esp32, , s3] = ESP_CHIPS;
    const app = classifyEspImage('app.bin', espImage(100_000, 0));
    expect(() => resolveEspImages([app], s3)).toThrow(/built for ESP32, but the board is an ESP32-S3/);
    const bl = classifyEspImage('bootloader.bin', espImage(0x7000, 0));
    expect(resolveEspImages([bl, app], esp32).map((x) => x.offset)).toEqual([0x1000, 0x10000]);
    expect(() => resolveEspImages([{ ...bl, offset: 0 }], esp32)).toThrow(/bootloader goes at 0x1000/);
    expect(() => resolveEspImages([classifyEspImage('bootloader.bin', espImage(0x10000, 0)), app], esp32)).toThrow(/overlaps/);
    expect(() => resolveEspImages([{ ...app, offset: 0x10010 }], esp32)).toThrow(EspImageError);
    expect(() => resolveEspImages([classifyEspImage('x.dat', pseudo(100))], esp32)).toThrow(/No flash offset/);
    expect(flashSizeFor(3_000_000)).toBe(4 * 1024 * 1024);
    expect(flashSizeFor(5_000_000)).toBe(8 * 1024 * 1024);
  });
});

describe('ESP32 ROM loader against the simulated chip', () => {
  it('resets into download mode with DTR/RTS, syncs, detects the chip and flashes bootloader + partitions + app', async () => {
    const { sim, loader } = wire();
    expect(sim.mode).toBe('app');
    const chip = await loader.connect();
    expect(chip.name).toBe('ESP32');
    expect(sim.mode).toBe('download');
    expect(await loader.changeBaud(460800)).toBe(true);
    expect(sim.deviceBaud).toBe(460800);
    const images = resolveEspImages(planEspImages([
      { name: 'bootloader.bin', data: espImage(26_001, 0, 3) },
      { name: 'partition-table.bin', data: partitionTable() },
      { name: 'arducopter.bin', data: espImage(300_000, 0, 7) },
    ]).images, chip);
    await loader.attachFlash(flashSizeFor(0x10000 + 300_000));
    expect(sim.flashSizeParam).toBe(4 * 1024 * 1024);
    for (const { offset, image } of images) await loader.writeImage(offset, image.data);
    for (const { offset, image } of images) expect([...sim.read(offset, image.data.length)]).toEqual([...image.data]);
    expect(sim.writes.map((w) => w[0])).toEqual([0x1000, 0x8000, 0x10000]);
    await loader.reset();
    await new Promise((r) => setTimeout(r, 150));
    expect(sim.mode).toBe('app');
  });

  it('ESP32-S3: 5-word FLASH_DEFL_BEGIN and bootloader at 0x0', async () => {
    const { sim, loader } = wire({ chip: 'ESP32-S3' });
    const chip = await loader.connect(true); // USB-Serial/JTAG first: fails on the classic circuit, then the classic reset works
    expect(chip.name).toBe('ESP32-S3');
    const [img] = resolveEspImages([classifyEspImage('bootloader.bin', espImage(20_000, 9))], chip);
    expect(img.offset).toBe(0);
    await loader.attachFlash(4 * 1024 * 1024);
    await loader.writeImage(img.offset, img.image.data);
    expect([...sim.read(0, 20_000)]).toEqual([...img.image.data]);
  });

  it('without DTR/RTS it waits for a manual BOOT-button entry, with a clear message if there is none', async () => {
    const { loader } = wire({}, { setSignals: undefined });
    await expect(loader.connect()).rejects.toThrow(/Hold its BOOT button/);
    const manual = wire({ downloadMode: true }, { setSignals: undefined });
    expect((await manual.loader.connect()).name).toBe('ESP32');
  });

  it('catches a bad write through the MD5 check', async () => {
    const { loader } = wire({ corruptAt: 0x10000 + 1234 });
    await loader.connect();
    await loader.attachFlash(4 * 1024 * 1024);
    await expect(loader.writeImage(0x10000, espImage(50_000, 0))).rejects.toThrow(/Verification failed at 0x10000/);
  });

  it('reports ROM errors (writing past the flash size given in SPI_SET_PARAMS)', async () => {
    const { loader } = wire({ flashSize: 2 * 1024 * 1024 });
    await loader.connect();
    await loader.attachFlash(2 * 1024 * 1024);
    await expect(loader.writeImage(0x1f0000, espImage(0x20000, 0))).rejects.toThrow(/failed to act on message/);
  });
});
