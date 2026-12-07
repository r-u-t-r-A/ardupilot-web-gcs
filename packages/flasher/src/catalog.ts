/** Types and lookups for catalog.json (see scripts/catalog.ts). */
export interface Catalog {
  generated: string;
  base: string;
  /** vehicle key -> [directory, file name, board directory suffix] */
  vehicles: Record<string, [string, string, string]>;
  /** release directories: "stable", "beta", "latest", "stable-4.7.3", ... */
  releases: string[];
  platforms: Record<string, CatalogPlatform>;
}
export interface CatalogPlatform {
  id: number;
  bl: string[];
  /** "vvvv:pppp" */
  usb: string[];
  brand?: string;
  maker?: string;
  /** vehicle -> [release index, version, image size, has "_with_bl.hex" (1/0)] */
  fw: Record<string, [number, string, number, number?][]>;
}
export interface Build {
  platform: string;
  vehicle: string;
  release: string;
  version: string;
  imageSize: number;
  url: string;
  /** Bootloader + firmware image for a first install over DFU, when the build server made one. */
  hexUrl?: string;
}

/** Boards that use this bootloader board id (several builds can share one, e.g. Here4FC/Here4AP). */
export function platformsForBoardId(c: Catalog, boardId: number): string[] {
  return Object.entries(c.platforms).filter(([, p]) => p.id === boardId).map(([name]) => name);
}

export function buildsFor(c: Catalog, platform: string, vehicle: string): Build[] {
  const p = c.platforms[platform];
  const v = c.vehicles[vehicle];
  if (!p || !v) return [];
  return (p.fw[vehicle] ?? []).map(([ri, version, imageSize, hex]) => {
    const release = c.releases[ri];
    const url = `${c.base}${v[0]}/${release}/${platform}${v[2]}/${v[1]}`;
    return { platform, vehicle, release, version, imageSize, url, hexUrl: hex ? url.replace(/\.apj$/, '_with_bl.hex') : undefined };
  });
}

/** Catalog vehicle key for a running firmware ('copter' -> 'Copter', heli frames -> 'Copter-heli'). */
export function vehicleKeyFor(firmware: string, isHeli = false): string | undefined {
  return ({ copter: isHeli ? 'Copter-heli' : 'Copter', plane: 'Plane', rover: 'Rover', sub: 'Sub', tracker: 'AntennaTracker' } as Record<string, string>)[firmware];
}
