/**
 * Builds catalog.json: every board (platform) with an ArduPilot bootloader and the .apj
 * builds available for it, from firmware.ardupilot.org/manifest.json.gz.
 *
 * Why: the manifest is 92 MB of JSON and firmware.ardupilot.org sends no CORS headers, so a
 * browser can't use it directly. The catalogue is ~100x smaller and ships with the app; the
 * "stable"/"beta"/"latest" entries never go stale because those URLs always point at the
 * current release.
 *
 *   npm run catalog -w @gcs/flasher [-- path/to/manifest.json(.gz)]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'catalog.json');
const src = process.argv[2];
const raw = src
  ? readFileSync(src)
  : Buffer.from(await (await fetch('https://firmware.ardupilot.org/manifest.json.gz')).arrayBuffer());
const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
const manifest = JSON.parse(text) as { firmware: Record<string, unknown>[] };

const BASE = 'https://firmware.ardupilot.org/';
const releaseDir = (t: string) =>
  t === 'OFFICIAL' ? 'stable' : t === 'BETA' ? 'beta' : t === 'DEV' ? 'latest' : t.startsWith('STABLE-') ? `stable-${t.slice(7)}` : null;

interface Platform {
  id: number;
  bl: string[];
  usb: string[];
  brand?: string;
  maker?: string;
  /** vehicle -> [release index, version, image size, has "_with_bl.hex" (1) or not (0)] */
  fw: Record<string, [number, string, number, number][]>;
}
const platforms: Record<string, Platform> = {};
const releases: string[] = [];
/**
 * vehicle -> [directory, file, board-directory suffix], verified against every URL.
 * Helicopter builds live under "<board>-heli" (e.g. Copter/stable/F4BY-heli/arducopter-heli.apj).
 */
const vehicles: Record<string, [string, string, string]> = {};
let skipped = 0;
/** "_with_bl.hex" images (bootloader + firmware) for first installs over DFU; ~7% of builds have none. */
const withBl = new Set(manifest.firmware.map((f) => String(f.url)).filter((u) => u.endsWith('_with_bl.hex')));

for (const f of manifest.firmware) {
  if (f.format !== 'apj') continue;
  const platform = String(f.platform);
  const rel = releaseDir(String(f['mav-firmware-version-type']));
  const m = String(f.url).match(/^https:\/\/firmware\.ardupilot\.org\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+\.apj)$/);
  if (!rel || !m || m[2] !== rel || !m[3].startsWith(platform)) {
    skipped++;
    continue;
  }
  const suffix = m[3].slice(platform.length);
  // Heli builds are vehicletype "Copter" too: key them separately ("Copter-heli").
  const vehicle = String(f.vehicletype) + suffix;
  const known = vehicles[vehicle];
  if (known && (known[0] !== m[1] || known[1] !== m[4] || known[2] !== suffix)) {
    throw new Error(`${vehicle}: inconsistent URL ${f.url} vs ${known.join(' ')}`);
  }
  vehicles[vehicle] = [m[1], m[4], suffix];
  let ri = releases.indexOf(rel);
  if (ri < 0) ri = releases.push(rel) - 1;
  const p = (platforms[platform] ??= {
    id: Number(f.board_id), bl: (f.bootloader_str as string[]) ?? [],
    usb: ((f.USBID as string[]) ?? []).map((u) => u.replace(/0x/g, '').replace('/', ':').toLowerCase()), fw: {},
  });
  if (f.brand_name) p.brand = String(f.brand_name);
  if (f.manufacturer) p.maker = String(f.manufacturer);
  const hex = String(f.url).replace(/\.apj$/, '_with_bl.hex');
  (p.fw[vehicle] ??= []).push([ri, String(f['mav-firmware-version']), Number(f.image_size), withBl.has(hex) ? 1 : 0]);
}

// Releases: aliases first, then newest numbered first
const order = (r: string) => (r === 'stable' ? -3 : r === 'beta' ? -2 : r === 'latest' ? -1 : 0);
const sortedRel = [...releases].sort((a, b) => order(a) - order(b) || b.localeCompare(a, undefined, { numeric: true }));
const remap = releases.map((r) => sortedRel.indexOf(r));
for (const p of Object.values(platforms)) {
  for (const list of Object.values(p.fw)) {
    for (const e of list) e[0] = remap[e[0]];
    list.sort((a, b) => a[0] - b[0]);
  }
}
const sortedPlatforms = Object.fromEntries(Object.entries(platforms).sort(([a], [b]) => a.localeCompare(b)));
const catalog = { generated: new Date().toISOString().slice(0, 10), base: BASE, vehicles, releases: sortedRel, platforms: sortedPlatforms };
writeFileSync(out, JSON.stringify(catalog));
// Small id -> board names table for the Overview (the full catalogue is only loaded for flashing)
const boards: Record<number, string[]> = {};
for (const [name, p] of Object.entries(sortedPlatforms)) (boards[p.id] ??= []).push(name);
writeFileSync(join(dirname(out), 'boards.json'), JSON.stringify(boards));
console.log(`${Object.keys(platforms).length} platforms, ${sortedRel.length} releases, ${Object.keys(vehicles).length} vehicles; skipped ${skipped}; ${(JSON.stringify(catalog).length / 1024).toFixed(0)} KB`);
console.log(vehicles);
