/** CRC-32 (reflected, poly 0xEDB88320) without pre/post inversion, as the ArduPilot bootloader computes it. */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, state = 0): number {
  for (let i = 0; i < data.length; i++) state = TABLE[(state ^ data[i]) & 0xff] ^ (state >>> 8);
  return state >>> 0;
}

const PAD = Uint8Array.of(0xff, 0xff, 0xff, 0xff);

/**
 * CRC the bootloader reports for the whole flash area after programming `image`:
 * the image followed by erased (0xFF) flash up to `flashSize` (Firmware.cs crc()).
 */
export function firmwareCrc(image: Uint8Array, flashSize: number): number {
  let state = crc32(image, 0);
  for (let i = image.length; i < flashSize - 1; i += 4) state = crc32(PAD, state);
  return state >>> 0;
}
