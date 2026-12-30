<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isWebSerialSupported, WebSerialTransport, WebSocketTransport, type Transport } from '@gcs/transport';
import { useLinkStore } from '../stores/link.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useGrantedPorts } from '../composables/serialPorts.ts';
import { hex4 } from '../format.ts';

const { t } = useI18n();
const link = useLinkStore();
const settings = useSettingsStore();
const serialOk = isWebSerialSupported();

// Selection: index into granted ports, or 'add' / 'ws'
const selection = ref<number | 'add' | 'ws'>(serialOk ? 'add' : 'ws');

const { ports, refresh } = useGrantedPorts((port) => {
  // A previously granted autopilot was plugged in: connect without asking.
  if (settings.autoConnect && link.connection === 'disconnected') {
    void link.connect(new WebSerialTransport(port, { baudRate: settings.baudRate })).catch(() => undefined);
  }
});

const portLabel = (p: SerialPort) => {
  const i = p.getInfo();
  return i.usbVendorId === undefined ? t('connect.serialPort') : `USB ${hex4(i.usbVendorId)}:${hex4(i.usbProductId ?? 0)}`;
};

const BAUDS = [57600, 115200, 230400, 460800, 921600, 1500000];
const busy = computed(() => link.connection === 'connecting');
const isSerial = computed(() => selection.value !== 'ws');

async function onConnect() {
  let t: Transport;
  try {
    if (selection.value === 'ws') {
      t = new WebSocketTransport(settings.wsUrl);
    } else if (selection.value === 'add') {
      t = await WebSerialTransport.request({ baudRate: settings.baudRate }); // needs this click's user gesture
      await refresh();
      selection.value = ports.value.indexOf((t as WebSerialTransport).port);
    } else {
      t = new WebSerialTransport(ports.value[selection.value], { baudRate: settings.baudRate });
    }
  } catch {
    return; // user dismissed the port chooser
  }
  await link.connect(t).catch(() => undefined); // error is shown from the store
}
</script>

<template>
  <div class="connection-bar">
    <template v-if="link.connection === 'disconnected'">
      <label>
        <span class="sr-only">{{ $t('connect.port') }}</span>
        <select v-model="selection" :disabled="busy">
          <template v-if="serialOk">
            <option v-for="(p, i) in ports" :key="i" :value="i">{{ portLabel(p) }}</option>
            <option value="add">{{ $t('connect.addPort') }}</option>
          </template>
          <option value="ws">{{ $t('connect.websocket') }}</option>
        </select>
      </label>
      <label v-if="isSerial">
        {{ $t('connect.baud') }}
        <select v-model.number="settings.baudRate">
          <option v-for="b in BAUDS" :key="b" :value="b">{{ b }}</option>
        </select>
      </label>
      <label v-else>
        {{ $t('connect.url') }}
        <input v-model.trim="settings.wsUrl" class="url" spellcheck="false" />
      </label>
      <label v-if="serialOk" class="check">
        <input v-model="settings.autoConnect" type="checkbox" />
        {{ $t('connect.autoConnect') }}
      </label>
      <button class="primary" :disabled="busy" @click="onConnect">{{ $t('connect.connect') }}</button>
    </template>
    <template v-else>
      <span class="muted">{{ link.transportLabel }}</span>
      <button class="danger" @click="link.disconnect()">
        {{ link.connection === 'connecting' ? $t('connect.connecting') : $t('connect.disconnect') }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.connection-bar {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}
label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--muted);
  font-size: 0.875rem;
}
.url {
  width: 14rem;
}
</style>
