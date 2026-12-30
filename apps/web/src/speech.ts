import { reactive, ref, shallowRef, watch } from 'vue';
import { SpeechQueue, type SpeechKind } from './speech-queue.ts';

/** Spoken messages through the browser's speech synthesis: voice settings, mute, and the queue. */
const KEY = 'gcs.voice.v1';
const synth: SpeechSynthesis | undefined = typeof window === 'undefined' ? undefined : window.speechSynthesis;

interface VoiceSettings {
  muted: boolean;
  /** voiceURI; '' = the browser's default English voice */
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

const queue = new SpeechQueue({
  cancel: () => synth?.cancel(),
  speak(text, done) {
    const u = new SpeechSynthesisUtterance(text);
    const v = voices.value.find((x) => x.voiceURI === voice.voice);
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'en-US'; // the texts are English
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

export function speak(text: string, kind: SpeechKind): void {
  if (synth && !voice.muted) queue.say(text, kind);
}
/** For the "Test voice" button: says it now, with the current settings. */
export function testVoice(text: string): void {
  queue.clear();
  speak(text, 'announcement');
}
