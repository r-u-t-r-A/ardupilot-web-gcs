<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Map as MlMap, Marker, GeoJSONSource, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { VehicleState } from '@gcs/vehicle';

const props = defineProps<{ vehicle: VehicleState | null; track: [number, number][] }>();
const emit = defineEmits<{ clearTrack: [] }>();

/**
 * Raster basemaps. Tiles are cached by the service worker (see vite.config.ts) as they are
 * viewed; no bulk download (the OSM tile policy forbids it).
 */
const BASEMAPS = {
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
type Basemap = keyof typeof BASEMAPS;

const container = ref<HTMLElement>();
const map = shallowRef<MlMap>();
const error = ref<string>();
const basemap = ref<Basemap>((localStorage.getItem('gcs.basemap') as Basemap) || 'satellite');
const follow = ref(true);
let vehicleMarker: Marker | undefined;
let homeMarker: Marker | undefined;
let centred = false;

function style(): StyleSpecification {
  return {
    version: 8,
    sources: Object.fromEntries(
      Object.entries(BASEMAPS).map(([k, b]) => [k, { type: 'raster', tiles: [...b.tiles], tileSize: 256, attribution: b.attribution, maxzoom: b.maxzoom }]),
    ),
    layers: [
      ...Object.keys(BASEMAPS).map((k) => ({
        id: k, type: 'raster' as const, source: k, layout: { visibility: (k === basemap.value ? 'visible' : 'none') as 'visible' | 'none' },
      })),
    ],
  };
}

function vehicleElement(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'vehicle-marker';
  el.innerHTML = `<svg viewBox="0 0 40 40" width="40" height="40" aria-label="Vehicle">
    <path d="M20 3 L33 35 L20 28 L7 35 Z" fill="#ff3b30" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg>`;
  return el;
}
function homeElement(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'home-marker';
  el.textContent = 'H';
  el.title = 'Home';
  return el;
}

onMounted(async () => {
  try {
    const ml = await import('maplibre-gl');
    const m = new ml.Map({
      container: container.value!,
      style: style(),
      center: [0, 20],
      zoom: 1.5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    m.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new ml.ScaleControl({ unit: 'metric' }), 'bottom-left');
    // Moving the map by hand stops following the vehicle
    m.on('dragstart', () => (follow.value = false));
    m.on('load', () => {
      m.addSource('track', { type: 'geojson', data: lineData() });
      m.addLayer({ id: 'track', type: 'line', source: 'track', paint: { 'line-color': '#ff3bd4', 'line-width': 2.5, 'line-opacity': 0.9 } });
    });
    vehicleMarker = new ml.Marker({ element: vehicleElement(), rotationAlignment: 'map' });
    homeMarker = new ml.Marker({ element: homeElement() });
    map.value = m;
    update();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e); // typically: WebGL unavailable
  }
});
onBeforeUnmount(() => map.value?.remove());

const lineData = () => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: props.track } });

function update() {
  const m = map.value;
  const v = props.vehicle;
  if (!m || !v) return;
  const hasFix = v.gps.fixType >= 2 && !(v.position.lat === 0 && v.position.lon === 0);
  if (hasFix) {
    const ll: [number, number] = [v.position.lon, v.position.lat];
    vehicleMarker!.setLngLat(ll).setRotation((v.attitude.yaw + 360) % 360);
    if (!vehicleMarker!.getElement().isConnected) vehicleMarker!.addTo(m);
    if (!centred) {
      m.jumpTo({ center: ll, zoom: 17 });
      centred = true;
    } else if (follow.value && !m.isMoving()) {
      const p = m.project(ll);
      const { clientWidth: w, clientHeight: h } = m.getContainer();
      // Re-centre only when the vehicle nears the edge: avoids a constantly sliding map
      if (p.x < w * 0.2 || p.x > w * 0.8 || p.y < h * 0.2 || p.y > h * 0.8) m.easeTo({ center: ll, duration: 400 });
    }
  } else {
    vehicleMarker?.remove();
  }
  if (v.home) {
    homeMarker!.setLngLat([v.home.lon, v.home.lat]);
    if (!homeMarker!.getElement().isConnected) homeMarker!.addTo(m);
  }
}

watch(() => props.vehicle, update);
watch(
  () => props.track,
  () => (map.value?.getSource('track') as GeoJSONSource | undefined)?.setData(lineData()),
);
watch(basemap, (b) => {
  localStorage.setItem('gcs.basemap', b);
  for (const k of Object.keys(BASEMAPS)) map.value?.setLayoutProperty(k, 'visibility', k === b ? 'visible' : 'none');
});
function centre() {
  const v = props.vehicle;
  follow.value = true;
  if (v && v.gps.fixType >= 2) map.value?.easeTo({ center: [v.position.lon, v.position.lat], duration: 400 });
}
</script>

<template>
  <div class="map-wrap">
    <div ref="container" class="map-canvas" />
    <div v-if="error" class="overlay">{{ $t('flight.mapUnavailable', { error }) }}</div>
    <div v-else-if="vehicle && vehicle.gps.fixType < 2" class="overlay small">{{ $t('flight.noFix') }}</div>
    <div class="tools">
      <select v-model="basemap" :aria-label="$t('flight.basemap')">
        <option value="satellite">{{ $t('flight.satellite') }}</option>
        <option value="streets">{{ $t('flight.streets') }}</option>
      </select>
      <button :class="{ on: follow }" :title="$t('flight.followHint')" @click="centre">{{ $t('flight.follow') }}</button>
      <button :title="$t('flight.clearTrack')" @click="emit('clearTrack')">{{ $t('flight.clearTrack') }}</button>
    </div>
  </div>
</template>

<style scoped>
.map-wrap {
  position: relative;
  min-height: 16rem;
  border-radius: 0.5rem;
  overflow: hidden;
  border: 1px solid var(--border);
  background: #1b2330;
}
.map-canvas {
  position: absolute;
  inset: 0;
}
.overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: #fff;
  background: #0009;
  padding: 1rem;
  text-align: center;
}
.overlay.small {
  inset: auto 0 2.5rem 0;
  background: none;
  pointer-events: none;
  text-shadow: 0 1px 3px #000;
}
.tools {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  display: flex;
  gap: 0.35rem;
}
.tools select,
.tools button {
  background: #000a;
  color: #fff;
  border-color: #fff4;
  font-size: 0.8rem;
}
.tools button.on {
  border-color: var(--accent);
  color: #9cd0ff;
}
:deep(.home-marker) {
  width: 1.6rem;
  height: 1.6rem;
  border-radius: 50%;
  background: #18a957;
  color: #fff;
  font-weight: 700;
  display: grid;
  place-items: center;
  border: 2px solid #fff;
  font-size: 0.85rem;
}
:deep(.vehicle-marker) {
  filter: drop-shadow(0 1px 2px #000a);
}
</style>
