<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed } from 'vue';
import { hasBatteryMonitor, type VehicleState } from '@gcs/vehicle';

const { t } = useI18n();
const props = defineProps<{ vehicle: VehicleState | null; homeDistance?: number }>();

type Level = 'good' | 'warn' | 'bad' | '';
interface Item { key: string; value: string; unit?: string; level?: Level; title?: string }

/** ArduPilot / Mission Planner thresholds: EKF variance > 0.5 warning, > 0.8 bad; vibration > 30 m/s/s warning, > 60 bad. */
const ekfLevel = (x: number): Level => (x > 0.8 ? 'bad' : x > 0.5 ? 'warn' : 'good');
const vibeLevel = (x: number): Level => (x > 60 ? 'bad' : x > 30 ? 'warn' : 'good');

const items = computed<Item[]>(() => {
  const v = props.vehicle;
  if (!v) return [];
  const f = (n: number, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '—');
  const ekfMax = v.ekf ? Math.max(v.ekf.velocity, v.ekf.posHoriz, v.ekf.posVert, v.ekf.compass) : undefined;
  const vibeMax = v.vibe ? Math.max(v.vibe.x, v.vibe.y, v.vibe.z) : undefined;
  const clips = v.vibe ? v.vibe.clip.reduce((a, b) => a + b, 0) : 0;
  const batt = hasBatteryMonitor(v);
  return [
    { key: 'altRel', value: f(v.position.altRel), unit: 'm' },
    { key: 'groundspeed', value: f(v.hud.groundspeed), unit: 'm/s' },
    { key: 'climb', value: f(v.hud.climb), unit: 'm/s' },
    { key: 'heading', value: f((v.attitude.yaw + 360) % 360, 0), unit: '°' },
    { key: 'homeDist', value: props.homeDistance === undefined ? '—' : f(props.homeDistance, 0), unit: props.homeDistance === undefined ? '' : 'm' },
    { key: 'throttle', value: f(v.hud.throttle, 0), unit: '%' },
    { key: 'voltage', value: batt ? f(v.battery.voltage, 2) : '—', unit: batt ? 'V' : '', title: batt ? undefined : t('flight.noBattery') },
    { key: 'current', value: batt ? f(v.battery.current, 1) : '—', unit: batt ? 'A' : '' },
    { key: 'remaining', value: !batt || v.battery.remaining < 0 ? '—' : String(v.battery.remaining), unit: !batt || v.battery.remaining < 0 ? '' : '%' },
    { key: 'sats', value: String(v.gps.satellites), level: v.gps.fixType >= 3 ? 'good' : 'bad', title: t('flight.fixType', { n: v.gps.fixType }) },
    { key: 'hdop', value: f(v.gps.hdop, 2), level: v.gps.hdop <= 1.4 ? 'good' : v.gps.hdop <= 2 ? 'warn' : 'bad' },
    {
      key: 'ekf', value: ekfMax === undefined ? '—' : f(ekfMax, 2), level: ekfMax === undefined ? '' : ekfLevel(ekfMax),
      title: v.ekf ? `velocity ${f(v.ekf.velocity, 2)}, horiz pos ${f(v.ekf.posHoriz, 2)}, vert pos ${f(v.ekf.posVert, 2)}, compass ${f(v.ekf.compass, 2)}` : undefined,
    },
    {
      key: 'vibe', value: vibeMax === undefined ? '—' : f(vibeMax, 0), unit: vibeMax === undefined ? '' : 'm/s²',
      level: vibeMax === undefined ? '' : clips > 0 ? 'warn' : vibeLevel(vibeMax),
      title: v.vibe ? `x ${f(v.vibe.x)}, y ${f(v.vibe.y)}, z ${f(v.vibe.z)}; clipping ${v.vibe.clip.join('/')}` : undefined,
    },
    { key: 'rssi', value: v.rc.rssi === 255 ? '—' : String(Math.round((v.rc.rssi / 254) * 100)), unit: v.rc.rssi === 255 ? '' : '%' },
  ];
});
</script>

<template>
  <section class="card quick">
    <div v-for="i in items" :key="i.key" class="item" :title="i.title">
      <span class="label">{{ $t(`flight.q.${i.key}`) }}</span>
      <span class="value" :class="i.level">{{ i.value }}<small v-if="i.unit">{{ i.unit }}</small></span>
    </div>
  </section>
</template>

<style scoped>
.quick {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
  gap: 0.6rem 0.75rem;
}
.item {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.label {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.value {
  font-size: 1.25rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.value small {
  margin-left: 0.2em;
  font-size: 0.7rem;
  font-weight: 400;
  color: var(--muted);
}
.good { color: var(--ok); }
.warn { color: var(--warn); }
.bad { color: var(--error); }
</style>
