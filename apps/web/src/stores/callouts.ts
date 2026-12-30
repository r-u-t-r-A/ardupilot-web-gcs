import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { sanitizeCalloutSettings, type Say } from '@gcs/vehicle';
import { i18n } from '../i18n/index.ts';
import { speak } from '../speech.ts';
import { useLinkStore } from './link.ts';

const KEY = 'gcs.callouts.v1';
/** Older than this, a value is no longer what the aircraft does (the page was suspended, say). */
const MAX_AGE_MS = 2000;

/** Settings of the spoken callouts, and their wording. When to speak is decided in the link worker. */
export const useCalloutsStore = defineStore('callouts', () => {
  const link = useLinkStore();
  const { t } = i18n.global;

  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* corrupt settings: defaults */
  }
  const settings = ref(sanitizeCalloutSettings(saved));
  watch(settings, (s) => localStorage.setItem(KEY, JSON.stringify(s)), { deep: true });
  watch(
    [() => link.connection, settings],
    ([c]) => {
      if (c === 'connected') void link.call('setCalloutSettings', JSON.parse(JSON.stringify(settings.value))).catch(() => undefined);
    },
    { deep: true },
  );
  const reset = () => (settings.value = sanitizeCalloutSettings());

  function phrase(s: Say): string {
    switch (s.kind) {
      case 'values': {
        const num = (k: string, v: number) => (k === 'climb' || k === 'voltage' ? v.toFixed(1) : String(Math.round(v)));
        // Airspeed alone is just the number: short, and right in any voice's language
        if (s.values.length === 1 && s.values[0][0] === 'airspeed') return num(...s.values[0]);
        return s.values.map(([k, v]) => t(`voice.say.${k}`, { n: num(k, v) })).join(', ');
      }
      case 'lowSpeed':
        return t('voice.say.lowSpeed', { n: Math.round(s.speed) });
      case 'mode':
        return t('voice.say.mode', { name: s.name.toLowerCase().replaceAll('_', ' ') });
      case 'status':
        return s.text;
      default:
        return t(`voice.say.${s.kind}`);
    }
  }

  function onSay(s: Say, time: number) {
    const value = s.kind === 'values' || s.kind === 'lowSpeed';
    if (value && Date.now() - time > MAX_AGE_MS) return;
    speak(phrase(s), s.kind === 'values' ? 'value' : s.kind === 'lowSpeed' ? 'lowSpeed' : s.kind === 'linkLost' ? 'alert' : 'announcement');
  }

  return { settings, reset, onSay };
});
