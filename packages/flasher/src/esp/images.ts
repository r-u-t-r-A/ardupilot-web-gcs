import { chipNameById, type EspChip } from './chips.ts';

export type EspRole = 'bootloader' | 'partitions' | 'app' | 'merged' | 'other';

export interface EspImage {
  name: string;
  data: Uint8Array;
  role: EspRole;
  /** Flash offset; undefined for a bootloader until the chip (and so its offset) is known. */
  offset?: number;
  /** chip_id from the image header, if it is an app/bootloader image. */
  chipId?: number;
}

export class EspImageError extends Error {}

const isAppImage = (d: Uint8Array, at = 0) => d.length >= at + 24 && d[at] === 0xe9;
const chipIdAt = (d: Uint8Array, at = 0) => (isAppImage(d, at) ? d[at + 12] | (d[at + 13] << 8) : undefined);
const isPartitionTable = (d: Uint8Array, at = 0) => d.length >= at + 2 && d[at] === 0xaa && d[at + 1] === 0x50;

/** What a .bin is, from its content (and name for bootloaders), and where it normally goes. */
export function classifyEspImage(name: string, data: Uint8Array): EspImage {
  const base = name.split('/').pop()!.toLowerCase();
  if (isPartitionTable(data)) return { name, data, role: 'partitions', offset: 0x8000 };
  // Merged image ("esptool merge_bin"): bootloader at 0x1000 (ESP32/S2) after 0xFF, or at 0 with a partition table at 0x8000 (S3/C3)
  if (data.length > 0x10000 && data[0] === 0xff && isAppImage(data, 0x1000) && isPartitionTable(data, 0x8000)) return { name, data, role: 'merged', offset: 0, chipId: chipIdAt(data, 0x1000) };
  if (data.length > 0x10000 && isAppImage(data, 0) && isPartitionTable(data, 0x8000)) return { name, data, role: 'merged', offset: 0, chipId: chipIdAt(data, 0) };
  if (isAppImage(data)) {
    if (/bootloader/.test(base)) return { name, data, role: 'bootloader', chipId: chipIdAt(data) };
    return { name, data, role: 'app', offset: 0x10000, chipId: chipIdAt(data) };
  }
  if (/ota_data/.test(base)) return { name, data, role: 'other', offset: 0xd000 };
  return { name, data, role: 'other' };
}

/**
 * Builds the flash plan from the files the user picked. An ESP-IDF "flasher_args.json" among
 * them gives the exact offsets ({"flash_files": {"0x1000": "bootloader/bootloader.bin", ...}}),
 * matched to the other files by name.
 */
export function planEspImages(files: { name: string; data: Uint8Array }[]): { images: EspImage[]; chip?: string } {
  const args = files.find((f) => f.name.toLowerCase().endsWith('flasher_args.json'));
  const bins = files.filter((f) => f !== args);
  const images = bins.map((f) => classifyEspImage(f.name, f.data));
  let chip: string | undefined;
  if (args) {
    let json: { flash_files?: Record<string, string>; extra_esptool_args?: { chip?: string } };
    try {
      json = JSON.parse(new TextDecoder().decode(args.data));
    } catch {
      throw new EspImageError('flasher_args.json is not valid JSON');
    }
    chip = json.extra_esptool_args?.chip;
    for (const [off, path] of Object.entries(json.flash_files ?? {})) {
      const want = path.split('/').pop()!;
      const img = images.find((i) => i.name.split('/').pop() === want);
      if (img) img.offset = parseInt(off, 16);
    }
  }
  return { images: images.sort((a, b) => (a.offset ?? 0x1000) - (b.offset ?? 0x1000)), chip };
}

/** Final offsets for a chip, and refusal of anything that can't be right. */
export function resolveEspImages(images: EspImage[], chip: EspChip, flashSize?: number): { offset: number; image: EspImage }[] {
  const out = images.map((image) => {
    const offset = image.offset ?? (image.role === 'bootloader' ? chip.bootloaderOffset : undefined);
    if (offset === undefined) throw new EspImageError(`No flash offset for ${image.name}: enter one`);
    if (offset % 0x1000) throw new EspImageError(`${image.name}: offset 0x${offset.toString(16)} is not on a 4 KB boundary`);
    if (image.chipId !== undefined && image.chipId !== chip.imageChipId) throw new EspImageError(`${image.name} is built for ${chipNameById(image.chipId)}, but the board is an ${chip.name}`);
    if (image.role === 'bootloader' && offset !== chip.bootloaderOffset) throw new EspImageError(`The ${chip.name} bootloader goes at 0x${chip.bootloaderOffset.toString(16)}, not 0x${offset.toString(16)}`);
    return { offset, image };
  }).sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    if (prev.offset + prev.image.data.length > out[i].offset) throw new EspImageError(`${prev.image.name} overlaps ${out[i].image.name}`);
  }
  const end = out.at(-1) ? out.at(-1)!.offset + out.at(-1)!.image.data.length : 0;
  if (flashSize && end > flashSize) throw new EspImageError(`The images need ${(end / 1048576).toFixed(1)} MB of flash`);
  return out;
}
