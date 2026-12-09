// Player-facing text. Every string a player reads comes from data/strings/<locale>.json through `t`; code holds
// keys, never sentences. Client-only: the locale never enters the sim, a match header or a log (AGENTS.md §3, §4),
// so a match and its log are the same in every language.
//
// The lookup, plural forms, fallback to the source language and language matching are i18next's; the files are in
// its JSON v4 layout (flat keys, `{{name}}` placeholders, `_one` / `_other` plural suffixes), which translation
// tools read as they are. This module only sets it up, and runs headless too (tests, tools): the browser-only
// parts (which language this device wants, fetching its file) are in src/client/locale.ts.
import i18next from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { pseudoLocalizeString } from 'pseudo-localization';
import en from '../../data/strings/en.json';
import shipped from '../../data/strings/locales.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
    keySeparator: false;
    nsSeparator: false;
  }
}

/** the language the game is written in, and the fallback for any key another language lacks */
export const SOURCE_LOCALE = 'en';
/** generated test languages: accented, longer English, and a mirrored right-to-left one. Reached with `?lang=`. */
export const PSEUDO_LOCALES = { 'en-XA': 'accented', 'ar-XB': 'bidi' } as const;
/** the languages this build ships (data/strings/locales.json), the source first */
export const LOCALES: string[] = shipped;
/** where the player's own choice of language is saved on this device ('' or missing: follow the device) */
export const LOCALE_STORAGE_KEY = 'lanternfall.lang';

const isPseudo = (tag: string): tag is keyof typeof PSEUDO_LOCALES => Object.hasOwn(PSEUDO_LOCALES, tag);

export const i18n = i18next.createInstance();

// the test languages are the source text run through pseudo-localization, markup left alone
i18n.use({
  type: 'postProcessor',
  name: 'pseudo',
  process(value: string, _key: string | string[], _options: unknown, translator: { language?: string }) {
    const tag = translator.language ?? '';
    if (!isPseudo(tag)) return value;
    return value
      .split(/(<[^>]+>)/)
      .map((part, index) =>
        index % 2 ? part : pseudoLocalizeString(part, { strategy: PSEUDO_LOCALES[tag] }),
      )
      .join('');
  },
});
// in a browser the language comes from `?lang=`, then the saved choice, then the device's languages
if (typeof document !== 'undefined') i18n.use(LanguageDetector);

void i18n.init({
  // synchronous: the source strings are bundled, so `t` works from the first line (and in headless tools and tests)
  initAsync: false,
  resources: { [SOURCE_LOCALE]: { translation: en } },
  partialBundledLanguages: true,
  ...(typeof document === 'undefined' ? { lng: SOURCE_LOCALE } : {}),
  fallbackLng: SOURCE_LOCALE,
  supportedLngs: [...LOCALES, ...Object.keys(PSEUDO_LOCALES)],
  keySeparator: false,
  nsSeparator: false,
  postProcess: ['pseudo'],
  // text goes into the page with textContent; the few places that build HTML escape player-typed text themselves
  interpolation: { escapeValue: false },
  detection: {
    order: ['querystring', 'localStorage', 'navigator'],
    lookupQuerystring: 'lang',
    lookupLocalStorage: LOCALE_STORAGE_KEY,
    caches: [],
  },
});

/** The text for a key in the current language. `count` among the values picks the plural form. */
export const t = i18n.t;

/** placeholder values for a string */
export type Vars = Record<string, string | number>;

/**
 * `t` for a key built from data (a map id, a hat id, an attribute in the page), which the type checker cannot
 * follow. A key no file has gives `fallback`, or the key itself so the gap is visible.
 */
export function tKey(key: string, vars?: Vars, fallback?: string): string {
  if (!i18n.exists(key, vars)) return fallback ?? key;
  // the one place a key is not a literal, so the one place the typed key check is stepped around
  return String(i18n.t(key as never, vars as never));
}

/** the language in use (a BCP 47 tag) */
export const currentLocale = () => i18n.language ?? SOURCE_LOCALE;

/** the tag to hand to the platform's formatters: a test language formats as the source does */
const formatLocale = () => (isPseudo(currentLocale()) ? SOURCE_LOCALE : currentLocale());

/** "a, b, c" (`unit`), "a, b and c" (`conjunction`) or "a, b or c" (`disjunction`), the language's way */
export function tList(items: string[], type: Intl.ListFormatType = 'unit'): string {
  const style = type === 'unit' ? 'narrow' : 'long';
  return new Intl.ListFormat(formatLocale(), { style, type }).format(items);
}

/** 0.7 -> "70%" */
export function tPercent(fraction: number): string {
  return new Intl.NumberFormat(formatLocale(), { style: 'percent' }).format(fraction);
}

/** 20 -> "20 sec", 2.5 -> "2.5 sec" */
export function tSeconds(seconds: number): string {
  const format = new Intl.NumberFormat(formatLocale(), {
    style: 'unit',
    unit: 'second',
    maximumFractionDigits: 1,
  });
  return format.format(seconds);
}

/** A plain number with `digits` decimals, the language's way. */
export function tNumber(value: number, digits = 0): string {
  const format = new Intl.NumberFormat(formatLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return format.format(value);
}

/** Run `listener` whenever the language changes, so text built in code is built again. */
export function onLocale(listener: () => void) {
  i18n.on('languageChanged', listener);
}

/**
 * Put the current language's text into the page. An element names its key in `data-i18n` (plain text) or
 * `data-i18n-html` (text with markup, from our own files only), and attributes in `data-i18n-attr` as
 * `attribute:key` pairs separated by commas. `vars` fills placeholders (the rules text quotes tuning numbers).
 * Hand-written because i18next ships no DOM binding and the ones for plain pages (loc-i18next, jquery-i18next)
 * are unmaintained or need jQuery; it is three loops over `tKey`.
 */
export function applyStrings(root: ParentNode, vars?: Vars) {
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    element.textContent = tKey(element.dataset.i18n!, vars);
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n-html]')) {
    element.innerHTML = tKey(element.dataset.i18nHtml!, vars);
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n-attr]')) {
    for (const pair of element.dataset.i18nAttr!.split(',')) {
      const [attribute, key] = pair.split(':').map((part) => part.trim());
      element.setAttribute(attribute, tKey(key, vars));
    }
  }
}
