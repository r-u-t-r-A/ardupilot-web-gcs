import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useLinkStore } from './link.ts';

/** Great-circle distance in metres. */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const MAX_TRACK = 5000;
/** ArduPilot repeats pre-arm failures every 30 s; older ones are treated as resolved. */
const PREARM_WINDOW_MS = 35_000;

export const useFlightStore = defineStore('flight', () => {
  const link = useLinkStore();

  // Track: positions appended when the vehicle has moved > 0.5 m. Replaced (not mutated)
  // at most every 500 ms so the map updates its line at a modest rate.
  const track = shallowRef<[number, number][]>([]);
  let pendingTrack: [number, number][] = [];
  let last: { lat: number; lon: number } | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  watch(
    () => link.vehicle?.position,
    (p) => {
      if (!p || (p.lat === 0 && p.lon === 0)) return;
      if (last && distanceM(last, p) < 0.5) return;
      last = { lat: p.lat, lon: p.lon };
      pendingTrack.push([p.lon, p.lat]);
      flushTimer ??= setTimeout(() => {
        flushTimer = undefined;
        track.value = [...track.value, ...pendingTrack].slice(-MAX_TRACK);
        pendingTrack = [];
      }, 500);
    },
  );
  watch(
    () => link.connection,
    (c) => {
      if (c !== 'connecting') return;
      track.value = [];
      pendingTrack = [];
      last = undefined;
    },
  );
  function clearTrack() {
    track.value = [];
  }

  // A clock so time-windowed lists expire even without new messages.
  const now = ref(Date.now());
  const clock = setInterval(() => (now.value = Date.now()), 1000);
  onScopeDispose(() => clearInterval(clock));

  /** Current pre-arm failures: distinct "PreArm:" texts seen recently, newest first. */
  const prearmMessages = computed(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = link.texts.length - 1; i >= 0; i--) {
      const t = link.texts[i];
      if (now.value - t.time > PREARM_WINDOW_MS) break;
      const m = t.text.match(/^(?:PreArm|Arm): (.*)$/);
      if (m && !seen.has(m[1])) {
        seen.add(m[1]);
        out.push(m[1]);
      }
    }
    return out;
  });

  const homeDistance = computed(() => {
    const v = link.vehicle;
    return v?.home && v.gps.fixType >= 2 ? distanceM(v.home, v.position) : undefined;
  });

  return { track, clearTrack, prearmMessages, homeDistance };
});
