import type { FirmwareVersion } from '@gcs/vehicle';
import type { Firmware } from '@gcs/vehicle';

const BASE = 'https://autotest.ardupilot.org/Parameters';

/** Latest-master folder names (Rover is served from APMrover2; its redirect has no CORS header). */
const LATEST: Partial<Record<Firmware, string>> = {
  copter: 'ArduCopter', plane: 'ArduPlane', rover: 'APMrover2', sub: 'ArduSub', tracker: 'AntennaTracker',
};
/** Folder names under versioned/. */
const VERSIONED: Partial<Record<Firmware, string>> = {
  copter: 'Copter', plane: 'Plane', rover: 'Rover', sub: 'Sub', tracker: 'Tracker',
};

export interface MetaSource {
  url: string;
  gzip: boolean;
  /** Versioned files never change, so they can be cached forever. */
  immutable: boolean;
  label: string;
}

/**
 * Candidate metadata files, best first: docs for the exact stable release the vehicle runs,
 * then the latest (master) docs, which describe nearly every parameter of recent firmware.
 */
export function metaSources(firmware: Firmware, version?: FirmwareVersion): MetaSource[] {
  const out: MetaSource[] = [];
  const vdir = VERSIONED[firmware];
  if (vdir && version && version.type === 'official') {
    const v = `${version.major}.${version.minor}.${version.patch}`;
    out.push({ url: `${BASE}/versioned/${vdir}/stable-${v}/apm.pdef.xml`, gzip: false, immutable: true, label: `stable ${v}` });
  }
  const latest = LATEST[firmware];
  if (latest) out.push({ url: `${BASE}/${latest}/apm.pdef.xml.gz`, gzip: true, immutable: false, label: 'latest' });
  return out;
}

export async function gunzipToText(data: ArrayBuffer): Promise<string> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}
