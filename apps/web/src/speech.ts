import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { i18n } from './i18n/index.ts';
import { SpeechQueue, type SpeechKind } from './speech-queue.ts';

/** Spoken messages through the browser's speech synthesis: voice settings, mute, and the queue. */
const KEY = 'gcs.voice.v1';
const synth: SpeechSynthesis | undefined = typeof window === 'undefined' ? undefined : window.speechSynthesis;

interface VoiceSettings {
  muted: boolean;
  /** voiceURI; '' = the browser's default for the language */
  voice: string;
  rate: number;
  volume: number;
}
function load(): VoiceSettings {
  let s: Partial<VoiceSettings> = {};
  try {
    s = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    /* corrupt settings: defaults */
  }
  const num = (x: unknown, d: number, lo: number, hi: number) => (typeof x === 'number' && x >= lo && x <= hi ? x : d);
  return { muted: s.muted === true, voice: typeof s.voice === 'string' ? s.voice : '', rate: num(s.rate, 1.1, 0.5, 2), volume: num(s.volume, 1, 0, 1) };
}

export const speechSupported = !!synth;
export const voice = reactive(load());
/** The browser refused to speak: it wants a click on the page first. */
export const speechBlocked = ref(false);

/** Filled asynchronously by the browser. */
export const voices = shallowRef<SpeechSynthesisVoice[]>([]);
const loadVoices = () => (voices.value = synth?.getVoices?.() ?? []);
loadVoices();
synth?.addEventListener?.('voiceschanged', loadVoices);

const speaks = (v: SpeechSynthesisVoice, lang: string) => v.lang.toLowerCase().split(/[-_]/)[0] === lang;
/**
 * What messages are spoken in: the app's language, or English if this device has no voice for it.
 * An English voice reading Polish can't be understood, and warnings must be.
 */
export const speechLanguage = computed(() => {
  const l = i18n.global.locale.value;
  return !voices.value.length || voices.value.some((v) => speaks(v, l)) ? l : 'en';
});
/** A text to be spoken, in that language. */
export const spoken = (key: string, values: Record<string, unknown> = {}): string => i18n.global.t(key, values, { locale: speechLanguage.value });
/** Voices read "12.5" by the decimal separator of their language. */
export const spokenNumber = (n: number, digits = 0): string => (speechLanguage.value === 'pl' ? n.toFixed(digits).replace('.', ',') : n.toFixed(digits));

const queue = new SpeechQueue({
  cancel: () => synth?.cancel(),
  speak(text, done, lang = speechLanguage.value) {
    const u = new SpeechSynthesisUtterance(text);
    const chosen = voices.value.find((x) => x.voiceURI === voice.voice);
    // In English any voice may be chosen (an accent); otherwise it must speak the text's language
    const v = chosen && (i18n.global.locale.value === 'en' || speaks(chosen, lang)) ? chosen : undefined;
    if (v) u.voice = v;
    u.lang = v?.lang ?? (lang === 'pl' ? 'pl-PL' : 'en-US');
    u.rate = voice.rate;
    u.volume = voice.volume;
    u.onstart = () => (speechBlocked.value = false);
    u.onend = done;
    u.onerror = (e) => {
      if (e.error === 'not-allowed') speechBlocked.value = true;
      done();
    };
    synth!.speak(u);
  },
});

watch(voice, (v) => localStorage.setItem(KEY, JSON.stringify(v)), { deep: true });
watch(() => voice.muted, (m) => m && queue.clear());

/** `lang`: when the text is not in `speechLanguage`, such as ArduPilot's own messages. */
export function speak(text: string, kind: SpeechKind, lang?: string): void {
  if (synth && !voice.muted) queue.say(text, kind, lang);
}
/** For the "Test voice" button: says it now, with the current settings. */
export function testVoice(text: string): void {
  queue.clear();
  speak(text, 'announcement');
}
