// Player-facing text lives in data/strings (AGENTS.md §3, §11). The type checker already rejects an unknown key
// passed to `t`; these tests cover what it cannot see: keys named in the pages' markup, keys built from data,
// keys nothing uses, other languages drifting from the source, and sentences written straight into UI code.
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { i18n, t, tKey, tList, LOCALES, SOURCE_LOCALE, PSEUDO_LOCALES } from '../src/client/i18n';

type Node = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
type Table = Record<string, string>;

const STRINGS_DIR = 'data/strings';
const PAGES = ['index.html', 'pad.html'];
const UI_CODE = ['src/client', 'src/pad'].flatMap((dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => `${dir}/${file}`),
);
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
/** attributes a player reads or hears */
const TEXT_ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'];

const readTable = (locale: string) =>
  JSON.parse(readFileSync(`${STRINGS_DIR}/${locale}.json`, 'utf8')) as Table;
const source = readTable(SOURCE_LOCALE);
const hasLetters = (text: string) => /\p{L}{2}/u.test(text);
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const placeholders = (text: string) =>
  [...text.matchAll(/\{\{\s*(\w+)[^}]*\}\}/g)].map((match) => match[1]).sort();
const isKey = (key: string) => key in source || `${key}_other` in source;

const isElement = (node: Node): node is Element => 'tagName' in node;
const attribute = (element: Element, name: string) => element.attrs.find((attr) => attr.name === name)?.value;
/** every element of a page, each with whether it sits inside `translate="no"` */
function elements(page: string): { element: Element; exempt: boolean }[] {
  const found: { element: Element; exempt: boolean }[] = [];
  const walk = (nodes: Node[], exempt: boolean) => {
    for (const node of nodes) {
      if (!isElement(node)) continue;
      const here = exempt || attribute(node, 'translate') === 'no';
      found.push({ element: node, exempt: here });
      walk(node.childNodes, here);
    }
  };
  walk(parse(readFileSync(page, 'utf8')).childNodes, false);
  return found;
}
const ownText = (element: Element) =>
  squash(
    element.childNodes
      .map((node) => ('value' in node && node.nodeName === '#text' ? node.value : ''))
      .join(' '),
  );
const allText = (element: Element): string =>
  squash(
    element.childNodes
      .map((node) =>
        isElement(node) ? allText(node) : node.nodeName === '#text' && 'value' in node ? node.value : '',
      )
      .join(' '),
  );
/** `attribute:key` pairs of an element's data-i18n-attr */
const attributeKeys = (element: Element) =>
  (attribute(element, 'data-i18n-attr') ?? '')
    .split(',')
    .filter(Boolean)
    .map((pair) => pair.split(':').map((part) => part.trim()) as [string, string]);

test('the list of shipped languages matches the files', () => {
  const files = readdirSync(STRINGS_DIR)
    .filter((file) => file.endsWith('.json') && file !== 'locales.json')
    .map((file) => file.slice(0, -'.json'.length));
  assert.deepStrictEqual([...LOCALES].sort(), files.sort());
  assert.strictEqual(LOCALES[0], SOURCE_LOCALE, 'the source language comes first');
});

test('every other language keeps to the source: no unknown keys, the same placeholders', () => {
  for (const locale of LOCALES.filter((tag) => tag !== SOURCE_LOCALE)) {
    for (const [key, text] of Object.entries(readTable(locale))) {
      const base = key.replace(PLURAL_SUFFIX, '');
      const original = source[key] ?? source[`${base}_other`];
      assert.ok(original !== undefined, `${locale}: ${key} is not a key of the source language`);
      assert.deepStrictEqual(placeholders(text), placeholders(original), `${locale}: ${key} placeholders`);
    }
  }
});

test('every shipped language is complete: each key, in each plural form the language has', () => {
  const pluralBases = new Set(
    Object.keys(source)
      .filter((key) => PLURAL_SUFFIX.test(key))
      .map((key) => key.replace(PLURAL_SUFFIX, '')),
  );
  for (const locale of LOCALES.filter((tag) => tag !== SOURCE_LOCALE)) {
    const table = readTable(locale);
    const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const key of Object.keys(source)) {
      if (PLURAL_SUFFIX.test(key)) continue;
      assert.ok(table[key]?.trim(), `${locale}: ${key} is missing`);
    }
    for (const base of pluralBases) {
      for (const form of forms)
        assert.ok(table[`${base}_${form}`]?.trim(), `${locale}: ${base}_${form} is missing`);
    }
  }
});

test('a plural key has an `_other` form, and `t` picks the form by count', () => {
  for (const key of Object.keys(source)) {
    if (!PLURAL_SUFFIX.test(key)) continue;
    assert.ok(`${key.replace(PLURAL_SUFFIX, '')}_other` in source, `${key} has no _other form`);
  }
  assert.strictEqual(t('feed.wickLost', { team: 'Dusk', count: 1 }), 'Dusk Matriarch snuffed: 1 wick left');
  assert.strictEqual(t('feed.wickLost', { team: 'Dusk', count: 2 }), 'Dusk Matriarch snuffed: 2 wicks left');
  assert.strictEqual(tKey('no.such.key', undefined, 'fallback'), 'fallback');
  assert.strictEqual(tList(['A', 'B'], 'disjunction'), 'A or B');
});

test("the pages' markup names real keys, and its inline English is the source text", () => {
  for (const page of PAGES) {
    for (const { element } of elements(page)) {
      const key = attribute(element, 'data-i18n');
      if (key !== undefined) {
        assert.ok(isKey(key), `${page}: data-i18n="${key}" is not in ${SOURCE_LOCALE}.json`);
        const inline = allText(element);
        // text with placeholders is written by the client once it has the values, so the page leaves it empty
        if (inline) assert.strictEqual(inline, squash(source[key]), `${page}: inline text of ${key}`);
        else assert.ok(placeholders(source[key]).length > 0, `${page}: ${key} has no inline text`);
      }
      const htmlKey = attribute(element, 'data-i18n-html');
      if (htmlKey !== undefined) {
        assert.ok(isKey(htmlKey), `${page}: data-i18n-html="${htmlKey}" is not in ${SOURCE_LOCALE}.json`);
        assert.strictEqual(
          allText(element),
          '',
          `${page}: ${htmlKey} is filled by the client; leave it empty`,
        );
      }
      for (const [name, attributeKey] of attributeKeys(element)) {
        assert.ok(isKey(attributeKey), `${page}: ${name}:${attributeKey} is not in ${SOURCE_LOCALE}.json`);
        assert.strictEqual(
          attribute(element, name),
          source[attributeKey],
          `${page}: ${name} of ${attributeKey}`,
        );
      }
    }
  }
});

test('no text in the pages is outside the string files', () => {
  for (const page of PAGES) {
    for (const { element, exempt } of elements(page)) {
      if (exempt || ['script', 'style'].includes(element.tagName)) continue;
      const keyed = attribute(element, 'data-i18n') !== undefined;
      const text = ownText(element);
      assert.ok(
        keyed || !hasLetters(text),
        `${page}: "${text}" in <${element.tagName}> needs data-i18n (or translate="no" if it is never translated)`,
      );
      const covered = attributeKeys(element).map(([name]) => name);
      for (const name of TEXT_ATTRIBUTES) {
        const value = attribute(element, name) ?? '';
        assert.ok(
          covered.includes(name) || !hasLetters(value),
          `${page}: ${name}="${value}" needs data-i18n-attr (or translate="no")`,
        );
      }
    }
  }
});

/** every string and template literal in the UI code and the pages' key attributes, as written */
function referencedKeys(): { literals: Set<string>; patterns: RegExp[] } {
  const literals = new Set<string>();
  const patterns: RegExp[] = [];
  for (const file of UI_CODE) {
    const code = readFileSync(file, 'utf8');
    for (const match of code.matchAll(/'([\w.]+)'/g)) literals.add(match[1]);
    // a key built from data: `map.${id}.name`. Only templates made of key characters and holes count, and each
    // hole stands for one dot-free segment
    for (const match of code.matchAll(/`((?:[\w.]|\$\{[^}`]*\})+)`/g)) {
      const template = match[1];
      if (!template.includes('${') || !/[a-z]\./.test(template)) continue;
      const shape = template
        .split(/\$\{[^}]*\}/)
        .map((piece) => piece.replace(/\./g, '\\.'))
        .join('[^.]+');
      patterns.push(new RegExp(`^${shape}$`));
    }
  }
  for (const page of PAGES) {
    for (const { element } of elements(page)) {
      for (const name of ['data-i18n', 'data-i18n-html']) {
        const key = attribute(element, name);
        if (key) literals.add(key);
      }
      for (const [, key] of attributeKeys(element)) literals.add(key);
    }
  }
  return { literals, patterns };
}

test('every key in the source file is used somewhere', () => {
  const { literals, patterns } = referencedKeys();
  for (const key of Object.keys(source)) {
    const base = key.replace(PLURAL_SUFFIX, '');
    const used = literals.has(key) || literals.has(base) || patterns.some((pattern) => pattern.test(base));
    assert.ok(used, `${key} is in ${SOURCE_LOCALE}.json but nothing refers to it`);
  }
});

test('keys built from data have their strings: every map, hat, option help and guide step', async () => {
  const { MAPS } = await import('../src/sim/world');
  const { WEARABLES } = await import('../src/client/cosmetics');
  const { STEPS } = await import('../src/client/firstnight');
  for (const id of Object.keys(MAPS)) {
    assert.ok(isKey(`map.${id}.name`), `map.${id}.name`);
    assert.ok(isKey(`map.${id}.blurb`), `map.${id}.blurb`);
  }
  for (const hat of WEARABLES) assert.ok(isKey(`hat.${hat.id}.name`), `hat.${hat.id}.name`);
  for (const step of STEPS) assert.ok(isKey(`firstNight.${step.id}.text`), `firstNight.${step.id}.text`);
});

/** calls and assignments that put text in front of a player */
const SHOWN =
  /(\.(textContent|placeholder|title|ariaLabel)\s*=|\b(toast|banner|netMsg|showNote|gone|say|confirm)\()\s*(['`])/;
test('UI code holds keys, not sentences', () => {
  for (const file of UI_CODE) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        const match = SHOWN.exec(line);
        if (!match || line.includes('i18n-exempt')) return;
        const literal = line.slice(match.index + match[0].length);
        assert.ok(
          !hasLetters(literal.split(match[4])[0].replace(/\$\{[^}]*\}/g, '')),
          `${file}:${index + 1} shows a literal; use t('key') (or mark the line i18n-exempt with the reason)`,
        );
      });
  }
});

test('the test languages change the text and keep placeholders and markup', async () => {
  for (const tag of Object.keys(PSEUDO_LOCALES)) {
    await i18n.changeLanguage(tag);
    const text = t('rules.matriarch');
    assert.notStrictEqual(text, source['rules.matriarch'], `${tag} left the text as it was`);
    assert.ok(text.includes('<b>') && text.includes('</b>'), `${tag} kept the markup`);
    assert.ok(t('toast.speed', { speed: 2 }).includes('2'), `${tag} kept the value`);
  }
  await i18n.changeLanguage(SOURCE_LOCALE);
});
