import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { DEFAULT_ACTIONS } from '@gcs/vehicle';

const KEY = 'gcs.settings.v1';

interface Persisted {
  wsUrl: string;
  baudRate: number;
  autoConnect: boolean;
  /** Ids of the actions shown on the Flight Data screen. */
  visibleActions: string[];
}

const defaults: Persisted = { wsUrl: 'ws://127.0.0.1:8765', baudRate: 115200, autoConnect: true, visibleActions: [...DEFAULT_ACTIONS] };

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
  const visibleActions = ref(Array.isArray(saved.visibleActions) ? saved.visibleActions : defaults.visibleActions);

  watch([wsUrl, baudRate, autoConnect, visibleActions], () => {
    localStorage.setItem(KEY, JSON.stringify({ wsUrl: wsUrl.value, baudRate: baudRate.value, autoConnect: autoConnect.value, visibleActions: visibleActions.value }));
  });

  return { wsUrl, baudRate, autoConnect, visibleActions };
});
