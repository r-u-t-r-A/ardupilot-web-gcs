/**
 * What may be spoken over what. Values and low-speed warnings are only useful fresh, so they are
 * never queued: they are skipped if something at least as important is being said (another follows
 * soon). Announcements and alerts come once, so they wait their turn, but not for long.
 */
export type SpeechKind = 'value' | 'announcement' | 'alert' | 'lowSpeed';

const PRIORITY: Record<SpeechKind, number> = { value: 0, announcement: 1, alert: 2, lowSpeed: 2 };
const QUEUED = new Set<SpeechKind>(['announcement', 'alert']);
/** A queued message older than this is dropped. */
const EXPIRY_MS = 8000;
/** Browsers sometimes never report the end of an utterance. */
const STUCK_MS = 15_000;

export class SpeechQueue {
  private current?: { kind: SpeechKind; at: number; token: number };
  private waiting: { text: string; lang?: string; kind: SpeechKind; at: number }[] = [];
  private token = 0;

  constructor(private readonly out: { speak(text: string, done: () => void, lang?: string): void; cancel(): void }, private readonly now: () => number = Date.now) {}

  say(text: string, kind: SpeechKind, lang?: string): void {
    if (this.current && this.now() - this.current.at > STUCK_MS) this.interrupt();
    if (!this.current) return this.start(text, kind, lang);
    if (PRIORITY[kind] > PRIORITY[this.current.kind]) {
      this.interrupt();
      return this.start(text, kind, lang);
    }
    if (QUEUED.has(kind)) {
      this.waiting.push({ text, lang, kind, at: this.now() });
      this.waiting.sort((a, b) => PRIORITY[b.kind] - PRIORITY[a.kind]); // stable: oldest first within a kind
    }
  }

  clear(): void {
    this.waiting = [];
    this.interrupt();
  }

  private interrupt() {
    this.current = undefined;
    this.out.cancel();
  }

  private start(text: string, kind: SpeechKind, lang?: string) {
    const token = ++this.token;
    this.current = { kind, at: this.now(), token };
    this.out.speak(text, () => {
      if (this.current?.token !== token) return; // interrupted: something else is speaking
      this.current = undefined;
      this.waiting = this.waiting.filter((w) => this.now() - w.at <= EXPIRY_MS);
      const next = this.waiting.shift();
      if (next) this.start(next.text, next.kind, next.lang);
    }, lang);
  }
}
