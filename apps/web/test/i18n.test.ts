import { afterEach, describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import { errorText } from '../src/i18n/errors.ts';
import { i18n, initialLanguage, polishPlural } from '../src/i18n/index.ts';
import pl from '../src/i18n/pl.json';

type Tree = { [k: string]: string | Tree };
const flat = (x: Tree, path = ''): [string, string][] =>
  Object.entries(x).flatMap(([k, v]) => (typeof v === 'string' ? [[path + k, v] as [string, string]] : flat(v, `${path}${k}.`)));
const EN = new Map(flat(en));
const PL = new Map(flat(pl));
afterEach(() => void (i18n.global.locale.value = 'en'));

describe('Polish texts match the English ones', () => {
  const differing = (of: (text: string) => unknown) => [...EN].filter(([k, v]) => PL.has(k) && JSON.stringify(of(v)) !== JSON.stringify(of(PL.get(k)!))).map(([k]) => k);

  it('has the same keys', () => {
    expect([...EN.keys()].filter((k) => !PL.has(k))).toEqual([]);
    expect([...PL.keys()].filter((k) => !EN.has(k))).toEqual([]);
  });
  it('keeps every placeholder', () => {
    expect(differing((s) => [...new Set(s.match(/\{[^}]*\}/g))].sort())).toEqual([]);
  });
  it('keeps parameter names, links and commands', () => {
    expect(differing((s) => [...new Set(s.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|https?:\/\/[^\s"]+/g))].sort())).toEqual([]);
  });
  it('has the plural forms Polish needs', () => {
    const forms = (s: string) => s.split(' | ').length;
    expect([...EN].filter(([k, v]) => forms(PL.get(k)!) !== (forms(v) > 1 ? forms(v) + 1 : 1)).map(([k]) => k)).toEqual([]);
  });
});

it('picks Polish plural forms', () => {
  const pick = (n: number) => ['one', 'few', 'many'][polishPlural(n, 3)];
  expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 112, 122, 0].map(pick)).toEqual(['one', 'few', 'few', 'many', 'many', 'many', 'many', 'many', 'few', 'many', 'many', 'few', 'many']);
  expect([0, 1, 3, 5].map((n) => polishPlural(n, 4))).toEqual([0, 1, 2, 3]);
});

it("starts in the user's choice, else the browser's language", () => {
  expect(initialLanguage('en', ['pl-PL'])).toBe('en');
  expect(initialLanguage(null, ['de-DE', 'pl'])).toBe('pl');
  expect(initialLanguage('xx', ['de-DE'])).toBe('en');
  expect(initialLanguage('toString')).toBe('en');
});

it('translates known errors and leaves the others alone', () => {
  const ack = new Error('No COMMAND_ACK for MAV_CMD_DO_SET_MODE');
  expect(errorText(ack)).toBe(ack.message);
  i18n.global.locale.value = 'pl';
  expect(errorText(ack)).toBe('Brak odpowiedzi autopilota (COMMAND_ACK) na MAV_CMD_DO_SET_MODE');
  expect(errorText('something else')).toBe('something else');
});
