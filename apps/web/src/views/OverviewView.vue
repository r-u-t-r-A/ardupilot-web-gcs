<script setup lang="ts">
import { computed } from 'vue';
import { hasBatteryMonitor, unhealthySensors } from '@gcs/vehicle';
import boards from '@gcs/flasher/boards.json';
import { useLinkStore } from '../stores/link.ts';
import { gpsFixName, hex4, mavStateName, mavTypeName, versionString } from '../format.ts';
import MessagesPanel from '../components/MessagesPanel.vue';

const link = useLinkStore();
const v = computed(() => link.vehicle);
const bad = computed(() => (v.value ? unhealthySensors(v.value.sensors) : []));
const f = (n: number, d = 1) => n.toFixed(d);
/** Board name: from the boot banner (exact build), else every build that uses this bootloader board id. */
const board = computed(() => {
  const id = v.value?.version?.boardId;
  const named = v.value?.boardName ?? (id !== undefined ? (boards as Record<string, string[]>)[id]?.join(' / ') : undefined);
  if (named && id) return `${named} (id ${id})`;
  return named ?? (id ? `id ${id}` : '—');
});
</script>

<template>
  <div v-if="link.connection === 'disconnected'" class="welcome card">
    <h2>{{ $t('welcome.title') }}</h2>
    <p>{{ $t('welcome.usb', { addPort: $t('connect.addPort') }) }}</p>
    <p>{{ $t('welcome.sitl', { cmd: 'npm run bridge' }) }}</p>
    <p class="muted">{{ $t('welcome.linux') }}</p>
  </div>

  <div v-else-if="!v" class="welcome card">
    <h2>{{ $t('link.waiting') }}</h2>
    <p class="muted">{{ $t('link.waitingHint') }}</p>
  </div>

  <div v-else class="overview">
    <section class="card">
      <h2>{{ $t('vehicle.title') }}</h2>
      <dl>
        <dt>{{ $t('vehicle.type') }}</dt><dd>{{ mavTypeName(v.mavType) }}</dd>
        <dt>{{ $t('vehicle.firmware') }}</dt><dd>{{ versionString(v.version) }}</dd>
        <dt>{{ $t('vehicle.board') }}</dt>
        <dd :title="v.version && (v.version.vendorId || v.version.productId) ? `USB ${hex4(v.version.vendorId)}:${hex4(v.version.productId)}` : undefined">{{ board }}</dd>
        <dt>{{ $t('vehicle.sysid') }}</dt><dd>{{ v.sysid }} / {{ v.compid }}</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('vehicle.state') }}</h2>
      <dl>
        <dt>{{ $t('vehicle.mode') }}</dt><dd class="big">{{ v.modeName }}</dd>
        <dt>{{ $t('vehicle.armed') }}</dt>
        <dd :class="v.armed ? 'armed' : 'ok'">{{ v.armed ? $t('vehicle.armed') : $t('vehicle.disarmed') }}</dd>
        <dt>{{ $t('vehicle.status') }}</dt><dd>{{ mavStateName(v.systemStatus) }}</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('vehicle.attitude') }}</h2>
      <dl>
        <dt>{{ $t('vehicle.roll') }}</dt><dd>{{ f(v.attitude.roll) }}°</dd>
        <dt>{{ $t('vehicle.pitch') }}</dt><dd>{{ f(v.attitude.pitch) }}°</dd>
        <dt>{{ $t('vehicle.yaw') }}</dt><dd>{{ f((v.attitude.yaw + 360) % 360) }}°</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('vehicle.gps') }}</h2>
      <dl>
        <dt>{{ $t('vehicle.fix') }}</dt><dd>{{ gpsFixName(v.gps.fixType) }}</dd>
        <dt>{{ $t('vehicle.sats') }}</dt><dd>{{ v.gps.satellites }}</dd>
        <dt>{{ $t('vehicle.hdop') }}</dt><dd>{{ f(v.gps.hdop, 2) }}</dd>
        <dt>{{ $t('vehicle.position') }}</dt><dd>{{ f(v.position.lat, 7) }}, {{ f(v.position.lon, 7) }}</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('vehicle.battery') }}</h2>
      <dl>
        <dt>{{ $t('vehicle.voltage') }}</dt><dd>{{ hasBatteryMonitor(v) ? `${f(v.battery.voltage, 2)} V` : '—' }}</dd>
        <dt>{{ $t('vehicle.current') }}</dt><dd>{{ hasBatteryMonitor(v) ? `${f(v.battery.current, 2)} A` : '—' }}</dd>
        <dt>{{ $t('vehicle.remaining') }}</dt><dd>{{ v.battery.remaining < 0 ? '—' : `${v.battery.remaining} %` }}</dd>
      </dl>
    </section>

    <section class="card">
      <h2>{{ $t('vehicle.sensors') }}</h2>
      <!-- present = 0 until the first SYS_STATUS arrives: unknown, not healthy -->
      <p v-if="!v.sensors.present" class="muted">{{ $t('vehicle.sensorsWaiting') }}</p>
      <p v-else-if="!bad.length" class="ok">{{ $t('vehicle.allHealthy') }}</p>
      <template v-else>
        <p class="error">{{ $t('vehicle.unhealthy') }}</p>
        <ul><li v-for="s in bad" :key="s">{{ $t(`sensor.${s}`, s) }}</li></ul>
      </template>
    </section>

    <MessagesPanel class="wide" />
  </div>
</template>

<style scoped>
.overview {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
  gap: 1rem;
  align-content: start;
}
.wide {
  grid-column: 1 / -1;
  max-height: 22rem;
}
.welcome {
  max-width: 40rem;
  margin: 3rem auto;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 1rem;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
dt { color: var(--muted); }
dd { margin: 0; text-align: right; }
.big { font-weight: 600; }
.armed { color: var(--error); font-weight: 600; }
.ok { color: var(--ok); }
.error { color: var(--error); }
ul { margin: 0.25rem 0 0; padding-left: 1.2rem; }
</style>
