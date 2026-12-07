import type { Segment } from './ihex.ts';

/**
 * ArduPilot's app_descriptor (libraries/AP_CheckFirmware/AP_CheckFirmware.h), which the
 * bootloader uses to check a firmware's board id and CRC. Found in a "_with_bl.hex" it tells
 * which board the file is for, so DFU flashing can refuse a wrong file before erasing.
 *
 * The bootloader also contains the signature bytes (as constants to compare against), so a
 * match only counts when the descriptor's image_size runs exactly to the end of the data
 * from an application start at or after the match's own segment start.
 */
const UNSIGNED = [0x40, 0xa2, 0xe4, 0xf1, 0x64, 0x68, 0x91, 0x06];
const SIGNED = [0x41, 0xa3, 0xe5, 0xf2, 0x65, 0x69, 0x92, 0x07];

export interface AppDescriptor {
  boardId: number;
  imageSize: number;
  /** Address where the application (after the bootloader) starts. */
  appStart: number;
  address: number;
  signed: boolean;
  gitHash: string;
}

export function findAppDescriptor(segments: Segment[]): AppDescriptor | undefined {
  for (const seg of segments) {
    const d = seg.data;
    const end = seg.address + d.length;
    for (let i = 0; i + 48 <= d.length; i++) {
      if (d[i] !== 0x40 && d[i] !== 0x41) continue;
      const sig = d[i] === 0x40 ? UNSIGNED : SIGNED;
      if (!sig.every((b, k) => d[i + k] === b)) continue;
      const dv = new DataView(d.buffer, d.byteOffset + i);
      const signed = sig === SIGNED;
      const imageSize = dv.getUint32(16, true);
      const o = signed ? 8 + 16 + 4 + 72 : 8 + 16;
      if (i + o + 4 > d.length) continue;
      const address = seg.address + i;
      const appStart = end - imageSize;
      if (imageSize < 1024 || appStart < seg.address || appStart > address) continue;
      return {
        boardId: dv.getUint16(o + 2, true),
        imageSize,
        appStart,
        address,
        signed,
        gitHash: dv.getUint32(20, true).toString(16).padStart(8, '0'),
      };
    }
  }
  return undefined;
}
