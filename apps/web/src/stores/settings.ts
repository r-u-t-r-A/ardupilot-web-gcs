import { defineStore } from 'pinia';
import { ref, watch } from 'vue';

const KEY = 'gcs.settings.v1';

interface Persisted {
  wsUrl: string;
  baudRate: number;
  autoConnect: boolean;
}

const defaults: Persisted = { wsUrl: 'ws://127.0.0.1:8765', baudRate: 115200, autoConnect: true };

export const useSettingsStore = defineStore('settings', () => {
  let saved: Partial<Persisted> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* corrupt settings: fall back to defaults */
  }
  const wsUrl = ref(saved.wsUrl ?? defaults.wsUrl);
  const baudRate = ref(saved.baudRate ?? defaults.baudRate);
  const autoConnect = ref(saved.autoConnect ?? defaults.autoConnect);

  watch([wsUrl, baudRate, autoConnect], () => {
    localStorage.setItem(KEY, JSON.stringify({ wsUrl: wsUrl.value, baudRate: baudRate.value, autoConnect: autoConnect.value }));
  });

  return { wsUrl, baudRate, autoConnect };
});
