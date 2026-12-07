import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SimBootloader, type SimBootloaderOptions } from '@gcs/mock-vehicle';
import {
  Bootloader, BootloaderError, buildsFor, crc32, firmwareCrc, parseApj, platformsForBoardId, vehicleKeyFor,
  type Catalog, type FlashProgress,
} from '../src/index.ts';
import catalogJson from '../catalog.json';

const catalog = catalogJson as unknown as Catalog;

/** A synthetic .apj, built the way ArduPilot's tools build them (zlib + base64 in JSON). */
function makeApj(image: Uint8Array, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({
    board_id: 1043, magic: 'APJFWv1', description: 'Firmware for a test board', image: Buffer.from(deflateSync(image)).toString('base64'),
    image_size: image.length, summary: 'Here4FC', version: '0.1', git_identity: 'abcdef12', board_revision: 0, ...fields,
  });
}
const testImage = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);

/** Wire a Bootloader client to a SimBootloader through async "USB". */
function rig(opts: Partial<SimBootloaderOptions> = {}) {
  let bl!: Bootloader;
  const sim = new SimBootloader({ send: (b) => queueMicrotask(() => bl.receive(b)), ...opts });
  const log: string[] = [];
  bl = new Bootloader({ write: async (b) => queueMicrotask(() => sim.receive(b)) }, (s) => log.push(s));
  return { bl, sim, log };
}

describe('crc', () => {
  it('uses the same table as the bootloader (Mission Planner Firmware.cs)', () => {
    expect(crc32(Uint8Array.of(1), 0)).toBe(0x77073096);
    expect(crc32(Uint8Array.of(2), 0)).toBe(0xee0e612c);
    expect(crc32(Uint8Array.of(255), 0)).toBe(0x2d02ef8d);
  });
  it('pads with erased flash up to the flash size', () => {
    const img = testImage(8);
    const flash = new Uint8Array(32).fill(0xff);
    flash.set(img);
    expect(firmwareCrc(img, 32)).toBe(crc32(flash, 0));
  });
});

describe('.apj', () => {
  it('decodes the image and pads to 4 bytes with 0xFF', async () => {
    const fw = await parseApj(makeApj(testImage(10)));
    expect(fw).toMatchObject({ boardId: 1043, imageSize: 10, summary: 'Here4FC', gitIdentity: 'abcdef12' });
    expect(fw.image.length).toBe(12);
    expect([...fw.image.subarray(0, 10)]).toEqual([...testImage(10)]);
    expect([...fw.image.subarray(10)]).toEqual([0xff, 0xff]);
  });
  it('rejects things that are not .apj files', async () => {
    await expect(parseApj('not json')).rejects.toThrow(/not JSON/);
    await expect(parseApj('{"a":1}')).rejects.toThrow(/no image/);
    await expect(parseApj(JSON.stringify({ board_id: 1, image: 'AAAA', image_size: 4 }))).rejects.toThrow(/decompress/);
    await expect(parseApj(makeApj(testImage(10), { image_size: 100 }))).rejects.toThrow(/expected 100/);
  });
});

describe('bootloader', () => {
  it('flashes: identify, erase, program, verify, reboot', async () => {
    const { bl, sim, log } = rig();
    const image = testImage(5000);
    const steps: FlashProgress[] = [];
    const info = await bl.flash(await parseApj(makeApj(image)), (p) => steps.push(p));
    expect(info).toMatchObject({ boardId: 1043, flashSize: 64 * 1024, blRev: 5 });
    expect([...sim.flash.subarray(0, 5000)]).toEqual([...image]);
    expect(sim.programmedBytes).toBe(5000);
    expect(sim.rebooted).toBe(true);
    expect([...new Set(steps.map((s) => s.step))]).toEqual(['sync', 'identify', 'erase', 'program', 'verify', 'reboot', 'done']);
    expect(steps.filter((s) => s.step === 'program').at(-1)!.fraction).toBe(1);
    expect(log.some((l) => /CRC expected 0x[0-9a-f]+, board 0x[0-9a-f]+/.test(l))).toBe(true);
  });

  it('refuses firmware for another board without erasing anything', async () => {
    const { bl, sim } = rig({ boardId: 140 });
    await expect(bl.flash(await parseApj(makeApj(testImage(100))))).rejects.toThrow(/board id 1043, but the connected board is id 140. Nothing was changed/);
    expect(sim.erased).toBe(false);
  });

  it('refuses an image larger than the flash', async () => {
    const { bl, sim } = rig({ flashSize: 1024 });
    await expect(bl.flash(await parseApj(makeApj(testImage(2000))))).rejects.toThrow(/larger than the board's flash/);
    expect(sim.erased).toBe(false);
  });

  it('detects a corrupted write by CRC and does not reboot', async () => {
    const { bl, sim } = rig({ corruptAt: 1234 });
    await expect(bl.flash(await parseApj(makeApj(testImage(3000))))).rejects.toThrow(/Verification failed/);
    expect(sim.rebooted).toBe(false);
  });

  it('gets in sync through leftover application traffic', async () => {
    const { bl, sim } = rig();
    sim.receive(Uint8Array.from([0xfd, 0x09, 0x00, 0x00, 0x12, 0xff, 0xbe, 0x00, 0x00, 0x00, 0x21])); // MAVLink-ish junk
    bl.receive(Uint8Array.from([0xfd, 0x09, 0x10, 0x12, 0x00])); // junk in our receive buffer too
    await expect(bl.identify()).resolves.toMatchObject({ boardId: 1043 });
  });

  it('reports a missing bootloader clearly', async () => {
    const bl = new Bootloader({ write: async () => undefined });
    await expect(bl.sync(400)).rejects.toBeInstanceOf(BootloaderError);
  });
});

describe('catalogue', () => {
  it('finds boards by bootloader board id and builds download URLs', () => {
    expect(platformsForBoardId(catalog, 1043)).toEqual(expect.arrayContaining(['Here4FC', 'Here4AP']));
    const builds = buildsFor(catalog, 'Here4FC', 'Copter');
    expect(builds[0]).toMatchObject({ release: 'stable', url: 'https://firmware.ardupilot.org/Copter/stable/Here4FC/arducopter.apj' });
    expect(builds.find((b) => b.release === 'stable-4.7.1')?.url).toBe('https://firmware.ardupilot.org/Copter/stable-4.7.1/Here4FC/arducopter.apj');
    expect(buildsFor(catalog, 'Here4FC', 'Copter-heli')[0].url).toBe('https://firmware.ardupilot.org/Copter/stable/Here4FC-heli/arducopter-heli.apj');
    expect(vehicleKeyFor('copter')).toBe('Copter');
    expect(vehicleKeyFor('rover')).toBe('Rover');
  });
});
