/** CRC-16-CCITT-FALSE, as used for DroneCAN multi-frame transfers. */
export function crc16(data: ArrayLike<number>, crc = 0xffff): number {
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** Transfer CRC: seeded with the data type signature (8 bytes, little-endian), then the payload. */
export function transferCrc(signature: bigint, payload: Uint8Array): number {
  const sig = new Uint8Array(8);
  for (let i = 0; i < 8; i++) sig[i] = Number((signature >> BigInt(8 * i)) & 0xffn);
  return crc16(payload, crc16(sig));
}
