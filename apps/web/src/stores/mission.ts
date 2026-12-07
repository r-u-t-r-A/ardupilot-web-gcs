import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { MAV_CMD, MAV_FRAME } from '@gcs/mavlink';
import {
  bearingDeg, distanceM, formatWaypoints, hasLocation, newItem, normalizeFrame, parseMissionFile, type MissionItem,
} from '@gcs/mission';
import type { MissionProgress, WireMissionItem } from '@gcs/vehicle';
import { useLinkStore } from './link.ts';

export interface Home {
  lat: number;
  lon: number;
  alt: number;
}

const PREFS = 'gcs.plan.v1';

/** The mission being edited (Mission Planner's Flight Plan grid + map). */
export const useMissionStore = defineStore('mission', () => {
  const link = useLinkStore();
  const items = ref<MissionItem[]>([]);
  /** Planned home: from the vehicle, a downloaded mission (item 0) or a file. */
  const plannedHome = ref<Home | null>(null);
  const selected = ref<number | null>(null);
  const dirty = ref(false);
  const progress = ref<(MissionProgress & { dir: 'up' | 'down' }) | null>(null);

  const prefs = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as { alt?: number; frame?: number };
  const defaultAlt = ref(prefs.alt ?? 30);
  const defaultFrame = ref(prefs.frame ?? MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT);
  watch([defaultAlt, defaultFrame], () => localStorage.setItem(PREFS, JSON.stringify({ alt: defaultAlt.value, frame: defaultFrame.value })));

  const firmware = computed(() => link.vehicle?.firmware ?? 'copter');
  const vehicleHome = computed<Home | null>(() => link.vehicle?.home ?? null);
  const home = computed<Home | null>(() => vehicleHome.value ?? plannedHome.value);
  const located = (it: MissionItem) => hasLocation(firmware.value, it.command) && !(it.x === 0 && it.y === 0);

  /** Leg distance and bearing from the previous position (home for the first), as Mission Planner's Dist / AZ columns. */
  const legs = computed(() => {
    let prev: { lat: number; lon: number } | null = home.value;
    return items.value.map((it) => {
      if (!located(it)) return null;
      const leg = prev ? { dist: distanceM(prev.lat, prev.lon, it.x, it.y), bearing: bearingDeg(prev.lat, prev.lon, it.x, it.y) } : null;
      prev = { lat: it.x, lon: it.y };
      return leg;
    });
  });
  const totalDistance = computed(() => legs.value.reduce((n, l) => n + (l?.dist ?? 0), 0));
  /** Polyline: home, then every item with a position. */
  const path = computed<[number, number][]>(() => [
    ...(home.value ? [[home.value.lon, home.value.lat] as [number, number]] : []),
    ...items.value.filter(located).map((it) => [it.y, it.x] as [number, number]),
  ]);

  function changed() {
    dirty.value = true;
  }
  /** Add a waypoint: after the selected item, or at the end (Mission Planner's click-to-add). */
  function add(lat: number, lon: number) {
    const it = newItem(MAV_CMD.MAV_CMD_NAV_WAYPOINT, lat, lon, defaultAlt.value, defaultFrame.value);
    const at = selected.value === null ? items.value.length : selected.value + 1;
    items.value.splice(at, 0, it);
    selected.value = at;
    changed();
  }
  function insertCommand(command: number) {
    const at = selected.value === null ? items.value.length : selected.value + 1;
    const ref = items.value[selected.value ?? -1];
    items.value.splice(at, 0, newItem(command, 0, 0, command === MAV_CMD.MAV_CMD_NAV_TAKEOFF ? defaultAlt.value : 0, ref?.frame ?? defaultFrame.value));
    selected.value = at;
    changed();
  }
  function move(i: number, lat: number, lon: number) {
    Object.assign(items.value[i], { x: lat, y: lon });
    changed();
  }
  function remove(i: number) {
    items.value.splice(i, 1);
    if (selected.value !== null && selected.value >= items.value.length) selected.value = items.value.length ? items.value.length - 1 : null;
    changed();
  }
  function shift(i: number, by: -1 | 1) {
    const j = i + by;
    if (j < 0 || j >= items.value.length) return;
    const [it] = items.value.splice(i, 1);
    items.value.splice(j, 0, it);
    selected.value = j;
    changed();
  }
  function setAllAlt(alt: number) {
    for (const it of items.value) if (located(it) || it.command === MAV_CMD.MAV_CMD_NAV_TAKEOFF) it.z = alt;
    changed();
  }
  function clear() {
    items.value = [];
    selected.value = null;
    changed();
  }

  /** ArduPilot mission on the wire: item 0 is home (the vehicle keeps its own home anyway). */
  function toWire(): WireMissionItem[] {
    const first = items.value.find(located);
    const h = home.value ?? (first ? { lat: first.x, lon: first.y, alt: 0 } : { lat: 0, lon: 0, alt: 0 });
    const plain = (it: MissionItem): WireMissionItem => ({
      frame: it.frame, command: it.command, current: 0, autocontinue: it.autocontinue,
      param1: it.param1, param2: it.param2, param3: it.param3, param4: it.param4, x: it.x, y: it.y, z: it.z,
    });
    return [plain(newItem(MAV_CMD.MAV_CMD_NAV_WAYPOINT, h.lat, h.lon, h.alt, MAV_FRAME.MAV_FRAME_GLOBAL)), ...items.value.map(plain)];
  }
  function fromWire(list: WireMissionItem[]) {
    const [h, ...rest] = list;
    if (h && !(h.x === 0 && h.y === 0)) plannedHome.value = { lat: h.x, lon: h.y, alt: h.z };
    items.value = rest.map((it) => ({ ...it, frame: normalizeFrame(it.frame), current: 0 }));
    selected.value = null;
    dirty.value = false;
  }

  async function read() {
    progress.value = { done: 0, total: 0, dir: 'down' };
    try {
      fromWire(await link.call('missionDownload', 0));
    } finally {
      progress.value = null;
    }
  }
  async function write() {
    progress.value = { done: 0, total: items.value.length + 1, dir: 'up' };
    try {
      await link.call('missionUpload', toWire(), 0);
      dirty.value = false;
    } finally {
      progress.value = null;
    }
  }
  function loadFile(name: string, text: string) {
    const f = parseMissionFile(name, text);
    items.value = f.items;
    if (f.home && !(f.home.lat === 0 && f.home.lon === 0)) plannedHome.value = f.home;
    selected.value = null;
    dirty.value = true;
  }
  function fileText(): string {
    return formatWaypoints({ home: home.value ?? undefined, items: items.value });
  }

  return {
    items, plannedHome, home, selected, dirty, progress, defaultAlt, defaultFrame, firmware, legs, totalDistance, path,
    located, add, insertCommand, move, remove, shift, setAllAlt, clear, read, write, loadFile, fileText, changed,
  };
});
