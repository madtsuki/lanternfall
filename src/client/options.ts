// Player options: sound, motion, text size and assists. Client-only (never in the sim or the match log), saved in
// localStorage. Defaults follow the OS: prefers-reduced-motion turns shake and flashes down.
import paletteJson from '../../data/palette.json';
import { t, tKey, tPercent } from './i18n';

export interface Options {
  /** 0..1 each */
  master: number;
  sfx: number;
  music: number;
  /** screen shake strength 0..1 */
  shake: number;
  /** no shake, no flicker or blinking, no bobbing, gentler pulses */
  reduceMotion: boolean;
  /** in-match text (toasts, tips, clock line) scale */
  text: number;
  /** solo and couch only: the match runs at this fraction of real time (ticks are the same, only the wall clock stretches) */
  speed: number;
  /** a ring, a glyph and an outline that don't rely on colour: ping "!" bubbles, seed icons over carriers, team marks */
  cues: boolean;
  /** team colours for the HUD, glows, tags and marks: tuned for different kinds of colour vision */
  palette: 'classic' | 'bluegold' | 'tealred' | 'contrast';
  /** a moon or sun badge on every firefly, so teams differ by shape as well as colour */
  emblems: boolean;
  /** Jump and Down latch: press once to hold, again to let go (for players who can't hold a button) */
  toggleHold: boolean;
  /** the wardrobe hat for this device's fireflies (src/client/cosmetics.ts); 'seasonal' follows the calendar */
  hat: string;
  /** the debug overlay (F1, or Options › Advanced): tick, state hash, hitboxes, bot intent, input masks */
  debug: boolean;
}

/** team colours per palette (Dusk, Dawn); CSS hex and Pixi numbers. Checked against deuteranopia, protanopia and
 *  tritanopia simulations: each pair keeps a clear lightness gap as well as a hue gap. data/palette.json holds the full
 *  shade set per palette; tools/gen-assets.mjs draws every team-coloured sprite from it once per palette. */
export const PALETTES = Object.fromEntries(
  Object.entries(paletteJson.palettes).map(([k, p]) => [k, [p.dusk.ui, p.dawn.ui]]),
) as Record<Options['palette'], [string, string]>;
export const teamCol = (team: number) => parseInt(PALETTES[options.palette][team].slice(1), 16);

const KEY = 'lanternfall.options';
const osReduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const DEFAULTS: Options = {
  master: 0.8,
  sfx: 0.9,
  music: 0.55,
  shake: osReduce ? 0 : 0.7,
  reduceMotion: osReduce,
  text: 1,
  speed: 1,
  cues: true,
  palette: 'classic',
  emblems: true,
  toggleHold: false,
  hat: 'seasonal',
  debug: false,
};

/**
 * Saved values over `defaults`, key by key: a key the defaults don't have is dropped, and so is a value of another type
 * (or not a finite number), or one `ok` turns down. What localStorage holds is never trusted as it stands.
 */
export function mergeSaved<T extends object>(
  defaults: T,
  saved: unknown,
  ok: { [K in keyof T]?: (v: T[K]) => boolean } = {},
): T {
  const out = { ...defaults };
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const k of Object.keys(defaults) as (keyof T)[]) {
    const v = (saved as Record<keyof T, unknown>)[k];
    if (typeof v !== typeof defaults[k] || (typeof v === 'number' && !Number.isFinite(v))) continue;
    const check = ok[k];
    if (check && !check(v as T[typeof k])) continue;
    out[k] = v as T[typeof k];
  }
  return out;
}
const unit = (v: number) => v >= 0 && v <= 1;
function load(): Options {
  try {
    return mergeSaved(DEFAULTS, JSON.parse(localStorage.getItem(KEY) ?? '{}'), {
      master: unit,
      sfx: unit,
      music: unit,
      shake: unit,
      text: (v) => v >= 0.5 && v <= 3,
      speed: (v) => v >= 0.25 && v <= 1,
      palette: (v) => Object.hasOwn(PALETTES, v),
      hat: (v) => v.length <= 32,
    });
  } catch {
    return { ...DEFAULTS };
  }
}
export const options: Options = load();
const listeners: ((o: Options) => void)[] = [];
export function onOptions(f: (o: Options) => void) {
  listeners.push(f);
  f(options);
}
export function setOption<K extends keyof Options>(k: K, v: Options[K]) {
  options[k] = v;
  try {
    localStorage.setItem(KEY, JSON.stringify(options));
  } catch {
    /* storage unavailable */
  }
  for (const f of listeners) f(options);
}

/** the page-wide effects of options: text scale and reduced motion as CSS hooks */
onOptions((o) => {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--ui', String(o.text));
  document.documentElement.classList.toggle('reduce-motion', o.reduceMotion);
  const [d, n] = PALETTES[o.palette] ?? PALETTES.classic;
  document.documentElement.style.setProperty('--color-dusk', d);
  document.documentElement.style.setProperty('--color-dawn', n);
});

/** a row's label is `opt.<k>` and its help line `opt.<k>.help`; a choice shows `label()` */
type Choice = [value: number | boolean | string, label: () => string];
type Row = { k: Exclude<keyof Options, 'hat' | 'debug'>; help?: true } & (
  { kind: 'range' } | { kind: 'seg'; opts: Choice[] }
);
const OFF = () => t('opt.value.off');
const ON = () => t('opt.value.on');
const NORMAL = () => t('opt.value.normal');
const ROWS: Row[] = [
  { k: 'master', kind: 'range' },
  { k: 'sfx', kind: 'range' },
  { k: 'music', kind: 'range' },
  {
    k: 'shake',
    kind: 'seg',
    opts: [
      [0, OFF],
      [0.4, () => t('opt.value.low')],
      [0.7, NORMAL],
      [1, () => t('opt.value.strong')],
    ],
  },
  {
    k: 'reduceMotion',
    help: true,
    kind: 'seg',
    opts: [
      [false, OFF],
      [true, ON],
    ],
  },
  {
    k: 'text',
    help: true,
    kind: 'seg',
    opts: [
      [1, NORMAL],
      [1.3, () => t('opt.value.large')],
      [1.65, () => t('opt.value.tv')],
    ],
  },
  {
    k: 'cues',
    help: true,
    kind: 'seg',
    opts: [
      [true, ON],
      [false, OFF],
    ],
  },
  {
    k: 'palette',
    help: true,
    kind: 'seg',
    opts: [
      ['classic', () => t('opt.palette.classic')],
      ['bluegold', () => t('opt.palette.bluegold')],
      ['tealred', () => t('opt.palette.tealred')],
      ['contrast', () => t('opt.palette.contrast')],
    ],
  },
  {
    k: 'emblems',
    help: true,
    kind: 'seg',
    opts: [
      [true, ON],
      [false, OFF],
    ],
  },
  {
    k: 'toggleHold',
    help: true,
    kind: 'seg',
    opts: [
      [false, () => t('opt.value.hold')],
      [true, () => t('opt.value.toggle')],
    ],
  },
  {
    k: 'speed',
    help: true,
    kind: 'seg',
    opts: [
      [0.7, () => tPercent(0.7)],
      [0.85, () => tPercent(0.85)],
      [1, () => tPercent(1)],
    ],
  },
];

/** build the options form into `el` (main menu and pause menu share one) */
export function mountOptions(el: HTMLElement, onChange?: () => void) {
  el.innerHTML = '';
  for (const r of ROWS) {
    const id = `opt-${r.k}`;
    const label = document.createElement('label');
    label.className = 'text-sm text-mute';
    label.htmlFor = id;
    const name = t(`opt.${r.k}`);
    label.textContent = name;
    if (r.help) {
      const help = document.createElement('small');
      help.className = 'block text-xs text-mute/70';
      help.textContent = tKey(`opt.${r.k}.help`);
      label.appendChild(help);
    }
    el.appendChild(label);
    if (r.kind === 'range') {
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = '0';
      inp.max = '100';
      inp.step = '5';
      inp.id = id;
      inp.value = String(Math.round((options[r.k] as number) * 100));
      inp.className = 'w-full accent-seed';
      inp.setAttribute('aria-valuetext', tPercent(Number(inp.value) / 100));
      inp.addEventListener('input', () => {
        setOption(r.k, (Number(inp.value) / 100) as never);
        inp.setAttribute('aria-valuetext', tPercent(Number(inp.value) / 100));
        onChange?.();
      });
      el.appendChild(inp);
    } else {
      const seg = document.createElement('div');
      seg.className = 'seg';
      seg.id = id;
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', name);
      const sync = () =>
        seg.querySelectorAll('button').forEach((b, i) => {
          const on = options[r.k] === r.opts[i][0];
          b.setAttribute('aria-pressed', String(on));
          b.setAttribute('aria-checked', String(on));
        });
      r.opts.forEach(([v, text]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text();
        b.setAttribute('role', 'radio');
        b.addEventListener('click', () => {
          setOption(r.k, v as never);
          sync();
          onChange?.();
        });
        seg.appendChild(b);
      });
      sync();
      el.appendChild(seg);
    }
  }
}
