import type { StyleSpecification } from 'maplibre-gl';

/**
 * Raster basemaps shared by the flight and plan maps. Tiles are cached by the service worker
 * (vite.config.ts) as they are viewed; no bulk download (the OSM tile policy forbids it).
 */
export const BASEMAPS = {
  satellite: {
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    maxzoom: 19,
  },
  streets: {
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxzoom: 19,
  },
} as const;
export type Basemap = keyof typeof BASEMAPS;

export const savedBasemap = (): Basemap => (localStorage.getItem('gcs.basemap') as Basemap) || 'satellite';

export function basemapStyle(active: Basemap): StyleSpecification {
  return {
    version: 8,
    sources: Object.fromEntries(
      Object.entries(BASEMAPS).map(([k, b]) => [k, { type: 'raster', tiles: [...b.tiles], tileSize: 256, attribution: b.attribution, maxzoom: b.maxzoom }]),
    ),
    layers: Object.keys(BASEMAPS).map((k) => ({
      id: k, type: 'raster' as const, source: k, layout: { visibility: (k === active ? 'visible' : 'none') as 'visible' | 'none' },
    })),
  };
}
