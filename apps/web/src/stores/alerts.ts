import { defineStore } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import { DETECTORS, sanitizeAlertSettings, type Alert, type AlertSettings, type AlertSnapshot } from '@gcs/vehicle';
import { i18n } from '../i18n/index.ts';
import { speak, spoken, spokenNumber } from '../speech.ts';
import { useLinkStore } from './link.ts';

const KEY = 'gcs.alerts.v1';

/** Alerts raised by the detectors in the link worker, and the detectors' settings. */
export const useAlertsStore = defineStore('alerts', () => {
  const link = useLinkStore();

  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* corrupt settings: defaults */
  }
  const settings = ref<AlertSettings>(sanitizeAlertSettings(saved));
  watch(settings, (s) => localStorage.setItem(KEY, JSON.stringify(s)), { deep: true });
  // A plain copy: reactive proxies can't be posted to the worker
  watch(
    [() => link.connection, settings],
    ([c]) => {
      if (c === 'connected') void link.call('setAlertSettings', JSON.parse(JSON.stringify(settings.value))).catch(() => undefined);
    },
    { deep: true },
  );
  function resetDetector(id: string) {
    settings.value[id] = sanitizeAlertSettings(undefined)[id];
  }

  const snap = shallowRef<AlertSnapshot>({ active: [], recent: [] });
  const active = computed(() => snap.value.active);
  const recent = computed(() => snap.value.recent);
  const unacknowledged = computed(() => active.value.filter((a) => !a.acked));

  const round = (a: Alert, num = (v: number, digits = 0) => v.toFixed(digits)) => Object.fromEntries(Object.entries(a.values).map(([k, v]) => [k, k === 'sink' || (a.code === 'airspeedDown' && k === 'change') ? num(v, 1) : num(Math.round(v))]));
  const text = (a: Alert) => i18n.global.t(`alerts.text.${a.code}`, round(a));
  const voiceText = (a: Alert) => spoken(`alerts.voice.${a.code}`, round(a, spokenNumber));

  /** What was last said, by alert id: each alert is spoken when raised and when it gets worse. */
  const said = new Map<number, string>();
  function onSnapshot(s: AlertSnapshot) {
    snap.value = s;
    for (const a of s.active) {
      if (said.get(a.id) === a.level || a.acked) continue;
      said.set(a.id, a.level);
      if (settings.value[a.detector]?.voice) speak(voiceText(a), 'alert');
    }
  }
  const ack = (id: number) => link.call('ackAlert', id);

  // The worker numbers alerts from 1 again after a page load only, so `said` stays valid across reconnects
  return { detectors: DETECTORS, settings, resetDetector, active, recent, unacknowledged, onSnapshot, ack, text };
});
