import { ref, watch } from 'vue';

/**
 * Spoken messages through the browser's speech synthesis. One message at a time: a new one
 * replaces whatever is still being said, because late flight information is worse than none.
 */
const KEY = 'gcs.speech.v1';
const synth: SpeechSynthesis | undefined = typeof window === 'undefined' ? undefined : window.speechSynthesis;

export const speechSupported = !!synth;
export const muted = ref(localStorage.getItem(KEY) === 'muted');
/** The browser refused to speak: it wants a click on the page first. */
export const speechBlocked = ref(false);

watch(muted, (m) => {
  localStorage.setItem(KEY, m ? 'muted' : 'on');
  if (m) synth?.cancel();
});

export function speak(text: string): void {
  if (!synth || muted.value) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; // the texts are English
  u.onstart = () => (speechBlocked.value = false);
  u.onerror = (e) => {
    if (e.error === 'not-allowed') speechBlocked.value = true;
  };
  synth.cancel();
  synth.speak(u);
}
