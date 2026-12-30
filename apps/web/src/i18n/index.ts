import { createI18n } from 'vue-i18n';
import en from './en.json';
import pl from './pl.json';

/** en.json is the source; test/i18n.test.ts checks that the others match it. */
const messages = { en, pl };
export type Language = keyof typeof messages;
/** Each language in its own words, so it can be found by someone who can't read the current one. */
export const LANGUAGES: Record<Language, string> = { en: 'English', pl: 'Polski' };

const KEY = 'gcs.language';
const isLanguage = (x: unknown): x is Language => typeof x === 'string' && Object.hasOwn(LANGUAGES, x);

/** The user's choice, else the first of the browser's languages that we have. */
export function initialLanguage(saved: string | null | undefined, preferred: readonly string[] = []): Language {
  if (isLanguage(saved)) return saved;
  return preferred.map((l) => l.toLowerCase().split('-')[0]).find(isLanguage) ?? 'en';
}

/** Polish has three plural forms (1 zmiana | 2 zmiany | 5 zmian), and a text may have one for zero before them. */
export function polishPlural(n: number, forms: number): number {
  const zero = forms > 3 ? 1 : 0;
  if (n === 0 && zero) return 0;
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  return zero + (n === 1 ? 0 : few ? 1 : 2);
}

const browser = typeof navigator === 'undefined' ? undefined : navigator;
export const i18n = createI18n({
  legacy: false,
  locale: initialLanguage(typeof localStorage === 'undefined' ? undefined : localStorage.getItem(KEY), browser?.languages),
  fallbackLocale: 'en',
  messages,
  pluralRules: { pl: polishPlural },
});

const showLanguage = () => {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = i18n.global.locale.value;
};
showLanguage();

export function setLanguage(l: Language): void {
  i18n.global.locale.value = l;
  localStorage.setItem(KEY, l);
  showLanguage();
}
