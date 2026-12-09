/// <reference types="vite/client" />
// Loading this device's language and writing the page in it. Browser only (the game page and the phone
// controller); src/client/i18n.ts sets i18next up and also runs headless.
import {
  i18n,
  SOURCE_LOCALE,
  LOCALES,
  LOCALE_STORAGE_KEY,
  currentLocale,
  applyStrings,
  onLocale,
  t,
  type Vars,
} from './i18n';

// one chunk per language, fetched only when it is the one in use; the source language is in the main bundle
const FILES = import.meta.glob<{ default: Record<string, string> }>([
  '../../data/strings/*.json',
  '!../../data/strings/en.json',
  '!../../data/strings/locales.json',
]);

/** a language's own name for itself ("Deutsch", "日本語"), from the platform */
export function localeName(tag: string): string {
  try {
    return new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** what the page's `{{placeholders}}` are filled with each time its text is applied (tuning numbers in the rules) */
let pageVars: Vars | undefined;
export function setPageVars(vars: Vars) {
  pageVars = vars;
}

/** fetch a shipped language's strings if they are not loaded yet; a failed fetch leaves the source language showing */
async function loadStrings(tag: string): Promise<void> {
  const file = FILES[`../../data/strings/${tag}.json`];
  if (!file || i18n.hasResourceBundle(tag, 'translation')) return;
  try {
    i18n.addResourceBundle(tag, 'translation', (await file()).default);
  } catch {
    /* offline or a stale deploy: every key falls back to the source language */
  }
}

/** write the page's own text (the elements that name a key), its language and its direction */
function refreshPage() {
  document.documentElement.lang = currentLocale();
  document.documentElement.dir = i18n.dir(currentLocale());
  applyStrings(document, pageVars);
}

/** Load the language i18next picked for this device, then write the page in it. Call once at start. */
export async function startLocale(): Promise<void> {
  onLocale(refreshPage);
  await loadStrings(currentLocale());
  // listeners registered before this (menus built in code) redraw with the loaded strings
  i18n.emit('languageChanged', currentLocale());
}

/** the player's saved choice of language, or '' when the game follows the device */
export function savedLocale(): string {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY) ?? '';
    return LOCALES.includes(saved) ? saved : '';
  } catch {
    return '';
  }
}

/** The player picks a language ('' : follow the device again). Saved on this device, never in a match or its log. */
export async function chooseLocale(tag: string): Promise<void> {
  try {
    if (tag) localStorage.setItem(LOCALE_STORAGE_KEY, tag);
    else localStorage.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
  const next = tag || deviceLocale();
  await loadStrings(next);
  await i18n.changeLanguage(next);
}

/** the shipped language that best fits the device's own list, by i18next's matching */
function deviceLocale(): string {
  const wanted = [...(navigator.languages ?? [navigator.language])];
  const match: unknown = i18n.services.languageUtils.getBestMatchFromCodes(wanted);
  return typeof match === 'string' && LOCALES.includes(match) ? match : SOURCE_LOCALE;
}

/**
 * The language row of the options form, appended to `form` (a label and a select, like its other rows). A build
 * that ships one language shows no row: there is nothing to choose.
 */
export function mountLanguage(form: HTMLElement) {
  if (LOCALES.length < 2) return;
  const label = document.createElement('label');
  label.className = 'text-sm text-mute';
  label.htmlFor = 'opt-lang';
  label.textContent = t('opt.lang');
  const select = document.createElement('select');
  select.id = 'opt-lang';
  select.className = 'min-h-10 w-full rounded-xl border border-white/15 bg-deep px-3 text-base text-ink';
  select.append(new Option(t('opt.lang.auto'), ''));
  for (const tag of LOCALES) select.append(new Option(localeName(tag), tag));
  select.value = savedLocale();
  select.addEventListener('change', () => void chooseLocale(select.value));
  form.append(label, select);
}
