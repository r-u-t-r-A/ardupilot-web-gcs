<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { GeoJSONSource, LngLatBoundsLike, Map as MlMap, Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useMissionStore } from '../../stores/mission.ts';
import { useLinkStore } from '../../stores/link.ts';
import { BASEMAPS, basemapStyle, savedBasemap, type Basemap } from '../map/basemaps.ts';

const { t } = useI18n();
/** Mission map: click to add a waypoint, drag markers to move them (Mission Planner's Flight Plan map). */
const ms = useMissionStore();
const link = useLinkStore();
const container = ref<HTMLElement>();
const map = shallowRef<MlMap>();
const error = ref<string>();
const basemap = ref<Basemap>(savedBasemap());
let ml: typeof import('maplibre-gl') | undefined;
let markers: Marker[] = [];
let homeMarker: Marker | undefined;
let vehicleMarker: Marker | undefined;

onMounted(async () => {
  try {
    ml = await import('maplibre-gl');
    const h = ms.home;
    const m = new ml.Map({
      container: container.value!,
      style: basemapStyle(basemap.value),
      center: h ? [h.lon, h.lat] : [0, 20],
      zoom: h ? 16 : 1.5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      doubleClickZoom: false,
    });
    m.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new ml.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('click', (e) => ms.add(e.lngLat.lat, e.lngLat.lng));
    m.on('load', () => {
      m.addSource('route', { type: 'geojson', data: route() });
      m.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#ffd23f', 'line-width': 2.5, 'line-dasharray': [2, 1] } });
    });
    map.value = m;
    rebuild();
    // Show an existing mission when the map opens. Never re-zoom while editing: the map
    // would jump under the cursor right after a click.
    if (ms.path.length > 1) zoomToMission();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});
onBeforeUnmount(() => map.value?.remove());

const route = () => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: ms.path } });

function wpElement(label: string, selected: boolean): HTMLElement {
  const el = document.createElement('div');
  el.className = `wp-marker${selected ? ' selected' : ''}`;
  el.textContent = label;
  return el;
}

/** Recreate the markers from the mission (simple, and fine for a few hundred items). */
function rebuild() {
  const m = map.value;
  if (!m || !ml) return;
  markers.forEach((mk) => mk.remove());
  markers = [];
  ms.items.forEach((it, i) => {
    if (!ms.located(it)) return;
    const el = wpElement(String(i + 1), ms.selected === i);
    el.title = `#${i + 1}`;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      ms.selected = i;
    });
    const mk = new ml!.Marker({ element: el, draggable: true }).setLngLat([it.y, it.x]).addTo(m);
    // Move the route with the marker while dragging (as Mission Planner does)
    const vertex = (ms.home ? 1 : 0) + ms.items.slice(0, i).filter(ms.located).length;
    mk.on('drag', () => {
      const p = mk.getLngLat();
      const coords = ms.path.slice();
      coords[vertex] = [p.lng, p.lat];
      (m.getSource('route') as GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
    });
    mk.on('dragend', () => {
      const p = mk.getLngLat();
      ms.move(i, p.lat, p.lng);
    });
    markers.push(mk);
  });
  const h = ms.home;
  if (h) {
    if (!homeMarker) {
      const el = document.createElement('div');
      el.className = 'home-marker';
      el.textContent = 'H';
      el.title = t('flight.home');
      homeMarker = new ml.Marker({ element: el });
    }
    homeMarker.setLngLat([h.lon, h.lat]).addTo(m);
  }
  (m.getSource('route') as GeoJSONSource | undefined)?.setData(route());
}

function zoomToMission() {
  const m = map.value;
  if (!m || !ms.path.length) return;
  if (ms.path.length === 1) return void m.jumpTo({ center: ms.path[0], zoom: 17 });
  const lons = ms.path.map((p) => p[0]);
  const lats = ms.path.map((p) => p[1]);
  m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]] as LngLatBoundsLike, { padding: 60, maxZoom: 18, duration: 0 });
}
defineExpose({ zoomToMission });

// Rebuild only when something shown actually changed. (ms.home comes from the vehicle snapshot,
// a new object ~60 times a second: watching it deeply would rebuild every marker each frame
// and break dragging.) A string key compares by value.
const shownKey = computed(() =>
  JSON.stringify([ms.items.map((i) => [i.x, i.y, i.command]), ms.selected, ms.home && [ms.home.lat, ms.home.lon]]),
);
watch(shownKey, rebuild);
watch(() => link.vehicle?.position, (p) => {
  const m = map.value;
  if (!m || !ml || !p || (p.lat === 0 && p.lon === 0)) return;
  if (!vehicleMarker) {
    const el = document.createElement('div');
    el.className = 'vehicle-dot';
    el.title = t('flight.vehicle');
    vehicleMarker = new ml.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(m);
    if (!ms.path.length) m.jumpTo({ center: [p.lon, p.lat], zoom: 16 });
  } else vehicleMarker.setLngLat([p.lon, p.lat]);
});
watch(basemap, (b) => {
  localStorage.setItem('gcs.basemap', b);
  for (const k of Object.keys(BASEMAPS)) map.value?.setLayoutProperty(k, 'visibility', k === b ? 'visible' : 'none');
});
</script>

<template>
  <div class="plan-map-wrap">
    <div ref="container" class="plan-map" />
    <div v-if="error" class="overlay">{{ $t('flight.mapUnavailable', { error }) }}</div>
    <div class="tools">
      <select v-model="basemap" :aria-label="$t('flight.basemap')">
        <option value="satellite">{{ $t('flight.satellite') }}</option>
        <option value="streets">{{ $t('flight.streets') }}</option>
      </select>
      <button @click="zoomToMission">{{ $t('plan.zoom') }}</button>
    </div>
    <div class="hint">{{ $t('plan.mapHint') }}</div>
  </div>
</template>

<style scoped>
.plan-map-wrap {
  position: relative;
  border-radius: 0.5rem;
  overflow: hidden;
  border: 1px solid var(--border);
  background: #1b2330;
  min-height: 14rem;
}
.plan-map {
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
.hint {
  position: absolute;
  bottom: 2.2rem;
  left: 50%;
  transform: translateX(-50%);
  background: #000a;
  color: #fff;
  font-size: 0.75rem;
  padding: 0.2rem 0.6rem;
  border-radius: 1rem;
  pointer-events: none;
}
:deep(.wp-marker) {
  width: 1.7rem;
  height: 1.7rem;
  border-radius: 50%;
  background: #ffd23f;
  color: #111;
  font-weight: 700;
  font-size: 0.78rem;
  display: grid;
  place-items: center;
  border: 2px solid #111;
  cursor: grab;
}
:deep(.wp-marker.selected) {
  background: #4da3ff;
  color: #fff;
  border-color: #fff;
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
:deep(.vehicle-dot) {
  width: 0.9rem;
  height: 0.9rem;
  border-radius: 50%;
  background: #ff3b30;
  border: 2px solid #fff;
}
</style>
