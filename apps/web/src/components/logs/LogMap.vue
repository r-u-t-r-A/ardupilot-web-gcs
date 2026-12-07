<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { GeoJSONSource, Map as MlMap, Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { basemapStyle, savedBasemap } from '../map/basemaps.ts';

/** The GPS track of a log; a marker follows the plot cursor. */
const props = defineProps<{ track: [number, number, number, number][]; cursor?: number }>();
const container = ref<HTMLElement>();
const map = shallowRef<MlMap>();
let marker: Marker | undefined;
const error = ref<string>();

const at = computed(() => {
  const tr = props.track;
  if (props.cursor === undefined || !tr.length) return undefined;
  let lo = 0;
  let hi = tr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tr[mid][0] < props.cursor) lo = mid + 1;
    else hi = mid;
  }
  return tr[lo];
});

onMounted(async () => {
  try {
    const ml = await import('maplibre-gl');
    const tr = props.track;
    const m = new ml.Map({ container: container.value!, style: basemapStyle(savedBasemap()), center: tr.length ? [tr[0][2], tr[0][1]] : [0, 20], zoom: tr.length ? 15 : 1.5, attributionControl: { compact: true }, dragRotate: false });
    m.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      m.addSource('track', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: tr.map((p) => [p[2], p[1]]) } } });
      m.addLayer({ id: 'track', type: 'line', source: 'track', paint: { 'line-color': '#ffd23f', 'line-width': 2.5 } });
      if (tr.length > 1) {
        const lngs = tr.map((p) => p[2]);
        const lats = tr.map((p) => p[1]);
        m.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 40, maxZoom: 18, duration: 0 });
      }
    });
    const el = document.createElement('div');
    el.className = 'log-cursor';
    marker = new ml.Marker({ element: el });
    map.value = m;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});
watch(at, (p) => {
  if (!map.value || !marker) return;
  if (!p) marker.remove();
  else marker.setLngLat([p[2], p[1]]).addTo(map.value);
});
onBeforeUnmount(() => map.value?.remove());
defineExpose({ source: () => map.value?.getSource('track') as GeoJSONSource | undefined });
</script>

<template>
  <div class="logmap">
    <div ref="container" class="map" />
    <p v-if="!track.length" class="overlay muted">{{ $t('logs.review.noTrack') }}</p>
    <p v-if="error" class="overlay err">{{ error }}</p>
  </div>
</template>

<style scoped>
.logmap {
  position: relative;
  height: 22rem;
  border-radius: 0.5rem;
  overflow: hidden;
  border: 1px solid var(--border);
}
.map {
  position: absolute;
  inset: 0;
}
.overlay {
  position: absolute;
  inset: auto 0 0 0;
  margin: 0;
  padding: 0.5rem;
  background: var(--card);
}
.err {
  color: var(--error);
}
:global(.log-cursor) {
  width: 0.9rem;
  height: 0.9rem;
  border-radius: 50%;
  background: #fff;
  border: 3px solid #ff5d5d;
  box-shadow: 0 0 0 2px #0006;
}
</style>
