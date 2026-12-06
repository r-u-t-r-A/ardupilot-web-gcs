import { createI18n } from 'vue-i18n';
import en from './en.json';

/** English only for now; keys are stable so translations can be added without code changes. */
export const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } });
