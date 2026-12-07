/**
 * ArduPilot .apj firmware files: JSON with a zlib-compressed, base64-encoded image.
 * Port of Mission Planner's ExtLibs/px4uploader/Firmware.cs and ArduPilot's uploader.py.
 */
export interface Apj {
  boardId: number;
  boardRevision: number;
  /** Image padded with 0xFF to a multiple of 4 bytes (as uploader.py does). */
  image: Uint8Array;
  imageSize: number;
  /** External flash image (some H7 boards); not supported by this flasher yet. */
  extfImageSize: number;
  summary: string;
  version: string;
  gitIdentity: string;
  description: string;
  buildTime?: Date;
}

const b64decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  // "deflate" in the Compression Streams API is zlib-wrapped deflate (RFC 1950).
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class ApjError extends Error {}

export async function parseApj(text: string): Promise<Apj> {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch {
    throw new ApjError('Not an .apj file (not JSON)');
  }
  if (typeof j.image !== 'string' || typeof j.board_id !== 'number') throw new ApjError('Not an .apj file (no image or board_id)');
  const imageSize = Number(j.image_size ?? 0);
  let raw: Uint8Array;
  try {
    raw = await inflateZlib(b64decode(j.image));
  } catch {
    throw new ApjError('Corrupt .apj file: image does not decompress');
  }
  if (imageSize && raw.length < imageSize) throw new ApjError(`Corrupt .apj file: image is ${raw.length} bytes, expected ${imageSize}`);
  const len = imageSize || raw.length;
  const padded = new Uint8Array(Math.ceil(len / 4) * 4).fill(0xff);
  padded.set(raw.subarray(0, len));
  return {
    boardId: j.board_id,
    boardRevision: Number(j.board_revision ?? 0),
    image: padded,
    imageSize: len,
    extfImageSize: Number(j.extf_image_size ?? 0),
    summary: String(j.summary ?? ''),
    version: String(j.version ?? ''),
    gitIdentity: String(j.git_identity ?? ''),
    description: String(j.description ?? ''),
    buildTime: typeof j.build_time === 'number' ? new Date(j.build_time * 1000) : undefined,
  };
}
