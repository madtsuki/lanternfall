// Keyboard bindings: remappable per keyboard player, saved on this device (never part of a match or its log).
// Solo play listens to both keyboard players' keys plus Z / X, so one player can use either hand.
import { B } from '../sim/bits';

export const ACTIONS = [
  ['left', 'Left', B.L],
  ['right', 'Right', B.R],
  ['up', 'Up', B.U],
  ['down', 'Down', B.D],
  ['jump', 'Jump / flap', B.JUMP],
  ['act', 'Action', B.ACT],
  ['ping', 'Ping Matriarch', B.PING],
] as const;
export type Action = (typeof ACTIONS)[number][0];
export type Binds = Record<Action, string[]>;

const DEFAULT: [Binds, Binds] = [
  {
    left: ['KeyA'],
    right: ['KeyD'],
    up: ['KeyW'],
    down: ['KeyS'],
    jump: ['KeyJ', 'Space'],
    act: ['KeyK', 'KeyF'],
    ping: ['KeyQ'],
  },
  {
    left: ['ArrowLeft'],
    right: ['ArrowRight'],
    up: ['ArrowUp'],
    down: ['ArrowDown'],
    jump: ['Period', 'Enter'],
    act: ['Slash', 'ShiftRight'],
    ping: ['Quote'],
  },
];
const KEY = 'lanternfall.keys';
const clone = (b: [Binds, Binds]) => JSON.parse(JSON.stringify(b)) as [Binds, Binds];

function load(): [Binds, Binds] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as [Partial<Binds>, Partial<Binds>] | null;
    if (v)
      return [
        { ...DEFAULT[0], ...v[0] },
        { ...DEFAULT[1], ...v[1] },
      ];
  } catch {
    /* storage unavailable */
  }
  return clone(DEFAULT);
}
export let binds = load();

export type KeyMap = Record<string, number>;
export const maps = { kb1: {} as KeyMap, kb2: {} as KeyMap, solo: {} as KeyMap };
function rebuild() {
  const mk = (b: Binds) => {
    const m: KeyMap = {};
    for (const [a, , bit] of ACTIONS) for (const k of b[a]) m[k] = (m[k] ?? 0) | bit;
    return m;
  };
  maps.kb1 = mk(binds[0]);
  maps.kb2 = mk(binds[1]);
  maps.solo = { ...maps.kb2, ...maps.kb1 };
  // the extra solo keys, unless the player has bound them to something
  if (!('KeyZ' in maps.solo)) maps.solo.KeyZ = B.JUMP;
  if (!('KeyX' in maps.solo)) maps.solo.KeyX = B.ACT;
}
rebuild();

/** bind `code` to `action` for keyboard player `who` (0 or 1); the key is taken off any other action it had there */
export function bind(who: 0 | 1, action: Action, code: string) {
  for (const [a] of ACTIONS) binds[who][a] = binds[who][a].filter((k) => k !== code);
  binds[who][action] = [code];
  save();
}
export function resetBinds() {
  binds = clone(DEFAULT);
  save();
}
function save() {
  rebuild();
  try {
    localStorage.setItem(KEY, JSON.stringify(binds));
  } catch {
    /* storage unavailable */
  }
}

/** "KeyA" -> "A", "ArrowLeft" -> "←" */
export function keyName(code: string): string {
  const named: Record<string, string> = {
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Space: 'Space',
    Enter: 'Enter',
    ShiftRight: 'Right Shift',
    ShiftLeft: 'Left Shift',
    Period: '.',
    Slash: '/',
    Quote: "'",
    Comma: ',',
    Semicolon: ';',
    ControlLeft: 'Left Ctrl',
    ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt',
    AltRight: 'Right Alt',
    Backspace: 'Backspace',
    Tab: 'Tab',
  };
  if (named[code]) return named[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

/** the remapping table, built into `el`: click a key, press the new one (Esc cancels) */
export function mountKeys(el: HTMLElement) {
  const draw = () => {
    el.innerHTML = `<table class="w-full border-collapse text-sm [&_td]:py-0.5 [&_th]:py-1 [&_th]:text-left [&_th]:font-normal [&_th]:text-mute">
      <tr><th>Keyboard</th><th>Player 1 (solo too)</th><th>Player 2</th></tr>
      ${ACTIONS.map(([a, label]) => `<tr><th scope="row">${label}</th>${[0, 1].map((who) => `<td><button type="button" class="key-btn min-h-8 w-full rounded-lg border border-white/15 bg-deep px-2 text-ink hover:bg-white/5" data-who="${who}" data-a="${a}">${binds[who as 0 | 1][a].map(keyName).join(' / ') || '—'}</button></td>`).join('')}</tr>`).join('')}
    </table>
    <button type="button" class="btn mt-2 min-h-8 py-1 text-sm" data-reset>Reset keys</button>`;
  };
  draw();
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-reset]')) {
      resetBinds();
      draw();
      return;
    }
    const b = t.closest<HTMLButtonElement>('.key-btn');
    if (!b) return;
    b.textContent = 'Press a key…';
    const onKey = (k: KeyboardEvent) => {
      k.preventDefault();
      k.stopImmediatePropagation();
      removeEventListener('keydown', onKey, true);
      if (k.code !== 'Escape') bind(Number(b.dataset.who) as 0 | 1, b.dataset.a as Action, k.code);
      draw();
      el.querySelector<HTMLElement>(
        `.key-btn[data-who="${b.dataset.who}"][data-a="${b.dataset.a}"]`,
      )?.focus();
    };
    addEventListener('keydown', onKey, true);
  });
}
