// Generates every SVG asset, the map, palette and manifest for Lanternfall.
// Usage: node tools/gen-assets.mjs [outDir=assets]
// Deterministic: same script => same bytes. Agents should edit this file, not the SVGs.
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.argv[2] || 'assets');

// Team shades per colour-vision palette live in data/palette.json (the same table drives the in-game Team colours option).
// `TEAMS` is the palette being drawn: classic by default, swapped while the per-palette variants are written below.
export const PALETTES = JSON.parse(
  fs.readFileSync(new URL('../data/palette.json', import.meta.url), 'utf8'),
).palettes;
const teamsOf = (pal) => ({
  dusk: { name: 'Dusk', ...pick(PALETTES[pal].dusk) },
  dawn: { name: 'Dawn', ...pick(PALETTES[pal].dawn) },
});
const pick = ({ pri, lite, dark, glow, deep }) => ({ pri, lite, dark, glow, deep });
export let TEAMS = teamsOf('classic');
export const SWIFT = '#5fe6ff',
  SWIFT_WING = '#d9fbff',
  FLAME = '#ffb43c';
export const N = {
  shell: '#2b2535',
  shell2: '#433a52',
  eye: '#fffaf0',
  pupil: '#140f1c',
  wing: '#eaf3ff',
  clay: '#9a8574',
  clay2: '#5f5047',
  clayLite: '#c2ab95',
  stone: '#4c5863',
  stone2: '#35404a',
  stoneLite: '#71808c',
  moss: '#3f7c45',
  mossLite: '#79c26a',
  bark: '#5a3d2b',
  barkLite: '#86603f',
  seed: '#efff8a',
  seedCore: '#ffffff',
  seedGlow: '#c8ff3c',
  moon: '#f4eed8',
  cream: '#efe9d8',
  fur: '#eae0cc',
  night: '#08121c',
};

let seed = 1234567;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const manifest = [];
const f = (n) => +n.toFixed(2);
const stops = (s) =>
  s.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('');
const rg = (id, s, a = '') => `<radialGradient id="${id}" ${a}>${stops(s)}</radialGradient>`;
const lg = (id, s, x1 = 0, y1 = 0, x2 = 0, y2 = 1) =>
  `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops(s)}</linearGradient>`;
const P = (d) => ({ defs: d.defs || '', body: d.body || '' });

let palette = 'classic';
/** writes one SVG; while a non-classic palette is being drawn it goes to palettes/<palette>/<rel> as id `<base>@<palette>` */
function write(rel, w, h, part, meta = {}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><defs>${part.defs}</defs>${part.body}</svg>\n`;
  const base = rel.replace(/\.svg$/, '').replace(/\//g, '.');
  if (palette !== 'classic') {
    meta = { ...meta, palette, base };
    rel = `palettes/${palette}/${rel}`;
  }
  const file = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, svg);
  manifest.push({
    id: palette === 'classic' ? base : `${base}@${palette}`,
    path: rel,
    kind: 'svg',
    w,
    h,
    ...meta,
  });
}

// ---------------------------------------------------------------- characters
// Glimmer / Ember body, 64x64, faces right. pose: idle|run|jump|carry|fly|strike|shoot
function bug(p, t, pose, o = {}) {
  const airborne = ['jump', 'fly', 'strike', 'shoot'].includes(pose) && (o.armor || pose === 'jump');
  const tilt = { run: -8, jump: -12, fly: -10, strike: -4, shoot: -6 }[pose] || 0;
  const lift = airborne ? -5 : 0;
  let defs =
    rg(
      p + 'g',
      [
        [0, '#ffffff'],
        [0.35, t.glow],
        [1, t.pri],
      ],
      'cx="0.4" cy="0.45" r="0.6"',
    ) +
    rg(p + 'h', [
      [0, t.glow, 0.55],
      [1, t.glow, 0],
    ]) +
    rg(p + 's', [
      [0, '#ffffff'],
      [0.4, N.seed],
      [1, N.seedGlow],
    ]);
  const legs = {
    stand: 'M30 40 L27 55 M36 41 L36 56 M41 40 L45 55',
    run: 'M30 40 L21 51 M36 41 L39 56 M41 40 L51 49',
    tuck: 'M30 40 Q27 46 32 48 M36 41 Q35 47 39 48 M41 40 Q43 46 46 46',
  }[airborne ? 'tuck' : pose === 'run' ? 'run' : 'stand'];
  const wingUp = airborne || pose === 'jump';
  let b = '';
  b += airborne
    ? `<ellipse cx="34" cy="60" rx="10" ry="2" fill="#000" opacity=".18"/>`
    : `<ellipse cx="34" cy="58" rx="17" ry="3.2" fill="#000" opacity=".28"/>`;
  // speed (Gossamer, swift Ember): long cyan wind ribbons streaming behind
  if (o.gossamer)
    b += `<g fill="none" stroke="${SWIFT}" stroke-linecap="round"><path d="M0 27 Q8 24 15 27" stroke-width="3" opacity=".9"/><path d="M-2 36 Q5 33 11 36" stroke-width="2.4" opacity=".7"/><path d="M1 45 Q8 42 14 45" stroke-width="3" opacity=".9"/></g>`;
  b += `<g transform="translate(0 ${lift}) rotate(${tilt} 34 36)">`;
  b += `<circle cx="22" cy="38" r="21" fill="url(#${p}h)"/>`;
  b += `<path d="${legs}" stroke="${N.shell}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
  // far wing
  b += `<ellipse cx="30" cy="24" rx="12" ry="5" fill="${N.wing}" opacity=".35" transform="rotate(${wingUp ? -65 : -25} 36 28)"/>`;
  // abdomen lantern
  b += `<ellipse cx="22" cy="38" rx="13" ry="10.5" fill="url(#${p}g)"/>`;
  b += `<path d="M17 29 Q14 38 17 47 M24 28.5 Q21 38 24 47.5" stroke="${t.dark}" stroke-width="1.6" fill="none" opacity=".35"/>`;
  // thorax
  b += o.armor
    ? `<ellipse cx="34" cy="35" rx="10" ry="9.5" fill="${t.dark}" stroke="${t.glow}" stroke-width="2"/><path d="M27 31 Q34 26 41 31" stroke="${t.glow}" stroke-width="2" fill="none"/>`
    : `<ellipse cx="34" cy="35" rx="8" ry="8" fill="${N.shell}"/><ellipse cx="32" cy="32" rx="3.5" ry="2.2" fill="${N.shell2}"/>`;
  // head
  b += `<circle cx="44" cy="27" r="9" fill="${t.pri}"/><path d="M37 23 Q42 17 49 19" stroke="${t.lite}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  b += `<path d="M43 19 Q43 9 51 6 M46 19 Q50 11 58 11" stroke="${N.shell}" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="51" cy="6" r="2.2" fill="${t.lite}"/><circle cx="58" cy="11" r="2.2" fill="${t.lite}"/>`;
  if (o.armor)
    b += `<path d="M34 27 Q35 13 46 13 Q56 14 55 26 L49 24 Q44 20 38 27 Z" fill="${t.dark}" stroke="${t.glow}" stroke-width="1.6"/><path d="M40 15 Q37 6 46 4 Q44 9 49 14 Z" fill="${o.weapon === 'flare' ? FLAME : '#ffffff'}" stroke="${t.dark}" stroke-width="1"/>`;
  b += `<circle cx="47.5" cy="27" r="3.8" fill="${N.eye}"/><circle cx="48.6" cy="27" r="1.9" fill="${N.pupil}"/>`;
  // near wing
  b += `<ellipse cx="30" cy="24" rx="13" ry="5.5" fill="${N.wing}" opacity=".62" stroke="#ffffff" stroke-opacity=".7" transform="rotate(${wingUp ? -55 : -18} 36 28)"/>`;
  // speed: a second pair of long dragonfly wings, swept back, cyan-edged
  if (o.gossamer)
    b += `<g transform="rotate(${wingUp ? -30 : -8} 34 26)"><path d="M34 26 Q18 12 2 14 Q14 22 34 28 Z" fill="${SWIFT_WING}" opacity=".85" stroke="${SWIFT}" stroke-width="1.6"/><path d="M34 28 Q16 26 4 32 Q18 34 34 30 Z" fill="${SWIFT_WING}" opacity=".7" stroke="${SWIFT}" stroke-width="1.3"/></g>`;
  if (o.weapon === 'lance') {
    const dx = pose === 'strike' ? 7 : 0;
    b += `<g transform="translate(${dx} 0)"><path d="M6 38 L50 35" stroke="${N.barkLite}" stroke-width="4" stroke-linecap="round"/><path d="M48 30 L64 35.5 L48 41 L51 35.5 Z" fill="#ffffff" stroke="${N.barkLite}" stroke-width="1.2"/><circle cx="10" cy="37.7" r="2.6" fill="${t.glow}"/></g>`;
    if (pose === 'strike')
      b += `<g stroke="#ffffff" stroke-linecap="round" opacity=".8"><path d="M14 33 H26" stroke-width="2"/><path d="M10 39 H24" stroke-width="2"/></g>`;
  }
  if (o.weapon === 'flare') {
    b += `<circle cx="55" cy="40" r="10" fill="${FLAME}" opacity=".35"/><path d="M48 38 H62 L60 47 Q55 50 50 47 Z" fill="${N.clay2}" stroke="${N.clay}" stroke-width="1.2"/><path d="M50 38 Q51 30 55 27 Q55 32 58 31 Q60 35 60 38 Z" fill="${FLAME}"/><path d="M53 38 Q54 34 56 32 Q57 35 58 38 Z" fill="#ffffff"/><path d="M41 38 L49 41" stroke="${N.shell}" stroke-width="2.4" stroke-linecap="round"/>`;
    if (pose === 'shoot')
      b += `<path d="M50 6 L53 11 L59 10 L55 14 L58 19 L52 16 L48 19 L49 13 Z" fill="${t.glow}" stroke="#ffffff" stroke-width="1"/>`;
  }
  b += `</g>`;
  if (pose === 'carry')
    b += `<circle cx="44" cy="9" r="10" fill="url(#${p}h)"/><circle cx="44" cy="9" r="5.5" fill="url(#${p}s)" stroke="${N.seedGlow}" stroke-width="1"/>`;
  return P({ defs, body: b });
}

// Matriarch, 96x96, faces right. pose: idle|flap|dive|hurt
function matriarch(p, t, pose) {
  const defs =
    rg(
      p + 'g',
      [
        [0, '#ffffff'],
        [0.3, t.glow],
        [1, t.pri],
      ],
      'cx="0.35" cy="0.45" r="0.65"',
    ) +
    rg(p + 'h', [
      [0, t.glow, 0.5],
      [1, t.glow, 0],
    ]) +
    lg(
      p + 'w',
      [
        [0, t.lite],
        [1, t.pri],
      ],
      0,
      0,
      1,
      1,
    );
  const wingRot = { idle: 0, flap: -28, dive: 32, hurt: 18 }[pose];
  const bodyRot = pose === 'dive' ? 32 : 0;
  let b = pose === 'dive' ? '' : `<ellipse cx="50" cy="90" rx="22" ry="3.5" fill="#000" opacity=".22"/>`;
  b += `<g transform="rotate(${bodyRot} 50 50)">`;
  b += `<circle cx="34" cy="56" r="30" fill="url(#${p}h)"/>`;
  // far wing
  b += `<g transform="rotate(${wingRot - 10} 52 46)" opacity=".55"><path d="M54 44 C46 12 26 6 18 18 C14 28 26 40 44 48 Z" fill="${t.dark}"/></g>`;
  // legs
  b += `<path d="M50 60 L45 73 M55 61 L55 75 M60 59 L65 71" stroke="${N.shell}" stroke-width="2.4" stroke-linecap="round"/>`;
  // abdomen lantern
  b += `<ellipse cx="34" cy="57" rx="19" ry="13" fill="url(#${p}g)"/><path d="M26 45 Q22 57 26 69 M35 44 Q31 57 35 70" stroke="${t.dark}" stroke-width="1.8" fill="none" opacity=".3"/>`;
  // thorax + fur
  b += `<ellipse cx="54" cy="50" rx="12" ry="12" fill="${N.fur}"/>`;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    b += `<path d="M${f(54 + Math.cos(a) * 9)} ${f(50 + Math.sin(a) * 9)} l${f(Math.cos(a) * 4)} ${f(Math.sin(a) * 4)}" stroke="#cbbfa8" stroke-width="1.6" stroke-linecap="round"/>`;
  }
  // head
  b += `<circle cx="66" cy="41" r="10" fill="${N.fur}"/><circle cx="70.5" cy="41" r="5" fill="${N.pupil}"/><circle cx="72" cy="39.4" r="1.6" fill="#ffffff"/>`;
  b += `<path d="M66 32 Q72 18 86 14 M68 32 Q78 24 90 25" stroke="${N.shell}" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
  for (let i = 0; i < 5; i++)
    b += `<path d="M${72 + i * 3} ${f(24 - i * 2.2)} l2 -3 M${75 + i * 3} ${f(27 - i * 0.4)} l3 -2" stroke="${N.shell}" stroke-width="1.2" stroke-linecap="round"/>`;
  // crown
  b += `<path d="M57 33 L59 23 L63.5 30 L67 18 L70.5 30 L75 23 L76 34 Z" fill="${t.glow}" stroke="${t.pri}" stroke-width="1.4" stroke-linejoin="round"/><circle cx="67" cy="28" r="2" fill="#ffffff"/>`;
  // near wings
  b += `<g transform="rotate(${wingRot} 52 46)">`;
  b += `<path d="M50 56 C38 62 24 76 30 84 C40 90 50 72 54 58 Z" fill="${t.dark}" stroke="${t.lite}" stroke-width="1.2"/>`;
  b += `<path d="M52 44 C40 12 16 6 8 22 C4 33 20 44 42 51 Z" fill="url(#${p}w)" stroke="${t.dark}" stroke-width="1.5"/>`;
  b += `<path d="M48 44 C38 26 26 18 16 22" stroke="${t.dark}" stroke-width="1.2" fill="none" opacity=".5"/>`;
  b += `<circle cx="24" cy="27" r="7" fill="${t.dark}"/><circle cx="24" cy="27" r="3.5" fill="${t.glow}"/>`;
  b += `</g>`;
  if (pose === 'dive')
    b += `<g stroke="#ffffff" stroke-linecap="round" opacity=".7"><path d="M6 46 H22" stroke-width="2.5"/><path d="M4 56 H18" stroke-width="2"/><path d="M8 66 H20" stroke-width="2.5"/></g>`;
  b += `</g>`;
  if (pose === 'hurt')
    b += `<g fill="#ffffff" opacity=".85"><path d="M78 20 l4 -8 l2 9 Z"/><path d="M14 70 l-6 4 l8 2 Z"/><path d="M84 66 l7 3 l-7 3 Z"/></g>`;
  return P({ defs, body: pose === 'hurt' ? `<g style="filter:brightness(1.6)">${b}</g>` : b });
}

// ---------------------------------------------------------------- world
function tileStone(p, top) {
  const defs = lg(p + 'a', [
    [0, N.stoneLite],
    [1, N.stone2],
  ]);
  let b = `<rect x="1" y="1" width="38" height="38" rx="5" fill="url(#${p}a)"/><path d="M4 6 Q4 3 7 3 H30" stroke="#a3b0ba" stroke-width="2" fill="none" opacity=".6" stroke-linecap="round"/><path d="M12 22 l6 4 l-2 7 M26 12 l3 6" stroke="${N.stone2}" stroke-width="1.6" fill="none"/>`;
  if (top)
    b += `<path d="M0 0 H40 V9 Q36 13 33 9 Q30 15 26 9 Q20 12 16 9 Q11 14 7 9 Q3 12 0 9 Z" fill="${N.moss}"/><path d="M0 3 H40" stroke="${N.mossLite}" stroke-width="3"/>`;
  return P({ defs, body: b });
}
function tilePlatform(p) {
  return P({
    body: `<rect x="0" y="3" width="40" height="12" rx="6" fill="${N.bark}"/><path d="M3 9 H37" stroke="${N.barkLite}" stroke-width="2" stroke-linecap="round" opacity=".7"/><path d="M0 4 Q10 -1 20 3 Q30 -1 40 4 V6 H0 Z" fill="${N.mossLite}"/><circle cx="9" cy="14" r="2" fill="${N.moss}"/><circle cx="29" cy="15" r="2.5" fill="${N.moss}"/>`,
  });
}
function tileBark() {
  return P({
    body: `<rect width="40" height="40" fill="${N.bark}"/><path d="M6 0 Q10 20 6 40 M20 0 Q16 20 20 40 M33 0 Q37 20 33 40" stroke="${N.barkLite}" stroke-width="2" fill="none" opacity=".6"/>`,
  });
}
function tileVine() {
  let b = `<path d="M20 0 Q14 10 20 20 Q26 30 20 40" stroke="${N.moss}" stroke-width="3" fill="none"/>`;
  [
    [16, 8, -30],
    [24, 18, 30],
    [16, 30, -30],
  ].forEach(
    ([x, y, r]) =>
      (b += `<ellipse cx="${x}" cy="${y}" rx="6" ry="3" fill="${N.mossLite}" transform="rotate(${r} ${x} ${y})"/>`),
  );
  return P({ body: b });
}
/** mushroom cap tile ('^'): a springy toadstool that throws whatever lands on it into the air. Drawn bouncy and bright
 * so it reads as "not stone" at a glance; rose cap + cream spots, never a team colour. */
function tileMushroom(p) {
  const defs =
    lg(p + 'c', [
      [0, '#ff7a8e'],
      [0.55, '#d9455f'],
      [1, '#8e2340'],
    ]) +
    lg(
      p + 's',
      [
        [0, N.cream],
        [1, N.clayLite],
      ],
      0,
      0,
      1,
      0,
    );
  let b = `<rect x="14" y="20" width="12" height="20" rx="4" fill="url(#${p}s)"/><path d="M15 26 H25" stroke="${N.clay}" stroke-width="1.5" opacity=".6"/>`;
  b += `<path d="M1 24 Q2 3 20 2 Q38 3 39 24 Q30 28 20 26 Q10 28 1 24 Z" fill="url(#${p}c)"/>`;
  b += `<path d="M6 12 Q12 5 20 5" stroke="#ffd0d8" stroke-width="2.5" fill="none" stroke-linecap="round" opacity=".7"/>`;
  [
    [11, 15, 3.2],
    [22, 10, 2.6],
    [30, 17, 3],
    [19, 20, 2],
  ].forEach(([x, y, r]) => (b += `<circle cx="${x}" cy="${y}" r="${r}" fill="${N.cream}"/>`));
  b += `<path d="M4 25 Q20 31 36 25" stroke="#5a1528" stroke-width="1.5" fill="none" opacity=".5"/>`;
  return P({ defs, body: b });
}
/** marks a hole that wraps top<->bottom: a pale mist pouring out of the gap with drifting motes (pivot: the gap edge) */
function wrapMist(p) {
  const defs = lg(p + 'm', [
    [0, '#bfe8ff', 0],
    [0.6, '#9fd8ff', 0.28],
    [1, '#e6f7ff', 0.6],
  ]);
  let b = `<path d="M0 120 Q8 60 20 0 H60 Q72 60 80 120 Z" fill="url(#${p}m)"/>`;
  [
    [22, 96, 2.5],
    [40, 70, 2],
    [58, 100, 2.5],
    [33, 40, 1.6],
    [50, 24, 1.4],
    [44, 108, 1.8],
  ].forEach(([x, y, r]) => (b += `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" opacity=".75"/>`));
  return P({ defs, body: b });
}
function glowseed(p) {
  return P({
    defs:
      rg(p + 'h', [
        [0, N.seedGlow, 0.6],
        [1, N.seedGlow, 0],
      ]) +
      rg(p + 's', [
        [0, '#ffffff'],
        [0.45, N.seed],
        [1, N.seedGlow],
      ]),
    body: `<circle cx="12" cy="12" r="12" fill="url(#${p}h)"/><ellipse cx="12" cy="12" rx="6" ry="7" fill="url(#${p}s)"/>`,
  });
}
function seedpod(p, n = 3) {
  let b = `<ellipse cx="40" cy="77" rx="26" ry="3" fill="#000" opacity=".3"/><path d="M40 78 Q38 60 40 44" stroke="${N.moss}" stroke-width="5" fill="none"/>`;
  b += `<path d="M40 70 Q22 66 14 54 Q28 54 40 64 Z" fill="${N.moss}"/><path d="M40 66 Q58 60 66 48 Q52 50 40 60 Z" fill="${N.mossLite}"/>`;
  b += `<path d="M18 30 Q22 48 40 48 Q58 48 62 30 Q50 38 40 36 Q30 38 18 30 Z" fill="${N.moss}"/>`;
  const pos = [
    [28, 30],
    [40, 24],
    [52, 30],
  ].slice(0, n);
  let defs =
    rg(p + 'h', [
      [0, N.seedGlow, 0.5],
      [1, N.seedGlow, 0],
    ]) +
    rg(p + 's', [
      [0, '#ffffff'],
      [0.45, N.seed],
      [1, N.seedGlow],
    ]);
  pos.forEach(
    ([x, y]) =>
      (b += `<circle cx="${x}" cy="${y}" r="11" fill="url(#${p}h)"/><ellipse cx="${x}" cy="${y}" rx="5.5" ry="6.5" fill="url(#${p}s)"/>`),
  );
  b += `<path d="M18 30 Q14 22 20 16 M62 30 Q66 22 60 16" stroke="${N.mossLite}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
  return P({ defs, body: b });
}
// kiln badges: a sword for the Lance (melee) and a bow for the Flare (ranged), so the weapon reads at a glance
const EMBLEM = {
  lance:
    '<g stroke="#fff" stroke-linecap="round" fill="none"><path d="M-5 5 L9 -9" stroke-width="3.6"/><path d="M-8.5 1.5 L-1.5 8.5" stroke-width="3"/><path d="M-5 5 L-9.5 9.5" stroke-width="2.6"/></g><circle cx="-10.5" cy="10.5" r="2" fill="#fff"/>',
  flare:
    '<g stroke="#fff" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M-5 -11 Q11 0 -5 11" stroke-width="3"/><path d="M-5 -11 L-5 11" stroke-width="1.3"/><path d="M-10 0 H9" stroke-width="2.2"/><path d="M5 -3.5 L9.5 0 L5 3.5" stroke-width="2.2"/><path d="M-10 0 l-2 -2.5 M-10 0 l-2 2.5" stroke-width="1.6"/></g>',
  gossamer: '<path d="M-8 6 Q-6 -8 8 -8 Q4 0 -2 2 Q4 2 6 6 Q-2 8 -8 6 Z" fill="#fff"/>',
};
function kiln(p, state, type) {
  const t = TEAMS[state];
  const defs =
    lg(
      p + 'c',
      [
        [0, N.clayLite],
        [0.5, N.clay],
        [1, N.clay2],
      ],
      0,
      0,
      1,
      0,
    ) +
    lg(
      p + 'f',
      t
        ? [
            [0, '#ffffff'],
            [0.4, t.glow],
            [1, t.pri],
          ]
        : [
            [0, '#3a2c25'],
            [1, '#14100d'],
          ],
      0,
      1,
      0,
      0,
    );
  let b = `<ellipse cx="50" cy="117" rx="46" ry="4" fill="#000" opacity=".3"/>`;
  b += `<path d="M8 118 L8 62 Q8 16 50 12 Q92 16 92 62 L92 118 Z" fill="url(#${p}c)"/>`;
  for (let y = 70; y < 118; y += 14)
    b += `<path d="M10 ${y} H90" stroke="${N.clay2}" stroke-width="1.2" opacity=".5"/>`;
  b += `<path d="M28 118 L28 76 Q28 54 50 52 Q72 54 72 76 L72 118 Z" fill="url(#${p}f)" stroke="${N.clay2}" stroke-width="3"/>`;
  if (!t)
    b += `<circle cx="44" cy="110" r="3" fill="#ff7a3c" opacity=".6"/><circle cx="56" cy="112" r="2" fill="#ff7a3c" opacity=".5"/>`;
  b += `<circle cx="50" cy="33" r="18" fill="${t ? t.pri : '#6d625a'}" stroke="${t ? t.dark : N.clay2}" stroke-width="3"/>`;
  b += `<g transform="translate(50 33) scale(1.15)">${EMBLEM[type]}</g>`;
  return P({ defs, body: b });
}
function hearth(p, t, filled = 0) {
  const defs =
    lg(p + 'b', [
      [0, t.dark],
      [1, t.deep],
    ]) +
    rg(p + 's', [
      [0, '#ffffff'],
      [0.45, N.seed],
      [1, N.seedGlow],
    ]) +
    rg(p + 'h', [
      [0, N.seedGlow, 0.5],
      [1, N.seedGlow, 0],
    ]);
  let b = `<ellipse cx="120" cy="196" rx="100" ry="4" fill="#000" opacity=".35"/>`;
  b += `<path d="M120 8 V28" stroke="${N.shell}" stroke-width="5"/><circle cx="120" cy="8" r="6" fill="none" stroke="${N.shell}" stroke-width="3"/>`;
  b += `<path d="M70 40 Q120 18 170 40 L176 52 H64 Z" fill="${t.pri}" stroke="${t.dark}" stroke-width="3"/>`;
  b += `<rect x="22" y="50" width="196" height="140" rx="40" fill="url(#${p}b)" stroke="${t.pri}" stroke-width="5"/>`;
  b += `<path d="M44 60 Q30 80 32 110" stroke="${t.lite}" stroke-width="4" fill="none" opacity=".45" stroke-linecap="round"/>`;
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const k = j * 4 + i,
        x = 60 + i * 40,
        y = 74 + j * 32;
      b += `<circle cx="${x}" cy="${y}" r="12" fill="#0b0812" stroke="${t.pri}" stroke-width="2.5"/>`;
      if (k < filled)
        b += `<circle cx="${x}" cy="${y}" r="14" fill="url(#${p}h)"/><ellipse cx="${x}" cy="${y}" rx="7" ry="8" fill="url(#${p}s)"/>`;
    }
  b += `<g transform="translate(120 38)">${crestMark(t === TEAMS.dusk ? 'dusk' : 'dawn', 9)}</g>`;
  return P({ defs, body: b });
}
function crestMark(team, s) {
  return team === 'dusk'
    ? `<path d="M${s * 0.4} ${-s} A${s} ${s} 0 1 0 ${s * 0.4} ${s} A${s * 0.8} ${s * 0.8} 0 1 1 ${s * 0.4} ${-s} Z" fill="#fff"/>`
    : `<circle r="${s * 0.55}" fill="#fff"/>` +
        Array.from({ length: 8 }, (_, i) => {
          const a = (i / 8) * Math.PI * 2;
          return `<path d="M${f(Math.cos(a) * s * 0.75)} ${f(Math.sin(a) * s * 0.75)} L${f(Math.cos(a) * s * 1.1)} ${f(Math.sin(a) * s * 1.1)}" stroke="#fff" stroke-width="${f(s * 0.22)}" stroke-linecap="round"/>`;
        }).join('');
}
function beetle(p, frame) {
  const defs =
    lg(p + 's', [
      [0, '#d39a55'],
      [0.55, '#8a5a2c'],
      [1, '#4a2f17'],
    ]) +
    rg(p + 'l', [
      [0, '#ffffff'],
      [0.5, '#fff3cc'],
      [1, '#ffd77a'],
    ]) +
    rg(p + 'h', [
      [0, '#fff3cc', 0.55],
      [1, '#fff3cc', 0],
    ]);
  const L =
    frame === 'walk'
      ? [
          [60, 100, 48, 126],
          [100, 104, 104, 128],
          [140, 100, 156, 124],
        ]
      : [
          [60, 100, 52, 127],
          [100, 104, 98, 128],
          [140, 100, 150, 127],
        ];
  let b = `<ellipse cx="100" cy="127" rx="82" ry="4" fill="#000" opacity=".32"/>`;
  b += `<circle cx="100" cy="22" r="26" fill="url(#${p}h)"/>`;
  b += L.map(
    ([a, c, d, e]) =>
      `<path d="M${a} ${c} L${d} ${e}" stroke="#2a1c12" stroke-width="7" stroke-linecap="round"/>`,
  ).join('');
  b += `<path d="M22 104 Q22 46 100 44 Q170 46 172 104 Z" fill="url(#${p}s)" stroke="#2a1c12" stroke-width="3"/>`;
  b += `<path d="M98 46 V104" stroke="#2a1c12" stroke-width="2.5"/><path d="M42 70 Q60 52 90 52" stroke="#f0c48a" stroke-width="4" fill="none" opacity=".55" stroke-linecap="round"/>`;
  b += `<circle cx="178" cy="92" r="18" fill="#3a271b" stroke="#2a1c12" stroke-width="3"/><circle cx="184" cy="88" r="4" fill="#fff6dc"/><path d="M190 100 Q200 104 196 112 M186 104 Q194 112 186 116" stroke="#2a1c12" stroke-width="3" fill="none" stroke-linecap="round"/>`;
  b += `<rect x="70" y="40" width="58" height="10" rx="5" fill="#5e3a22" stroke="#2a1c12" stroke-width="2"/>`;
  b += `<path d="M100 40 V30" stroke="#2a1c12" stroke-width="3"/><rect x="88" y="8" width="24" height="24" rx="6" fill="url(#${p}l)" stroke="#2a1c12" stroke-width="3"/><path d="M86 8 H114" stroke="#2a1c12" stroke-width="4" stroke-linecap="round"/>`;
  return P({ defs, body: b });
}
function gate(p, t) {
  let b = `<ellipse cx="60" cy="197" rx="56" ry="4" fill="#000" opacity=".32"/>`;
  b += `<path d="M8 200 V70 Q8 14 60 12 Q112 14 112 70 V200 H90 V76 Q90 38 60 36 Q30 38 30 76 V200 Z" fill="${N.stone}" stroke="${N.stone2}" stroke-width="3"/>`;
  b += `<path d="M14 196 V72 Q14 22 60 18" stroke="${N.stoneLite}" stroke-width="3" fill="none" opacity=".6"/>`;
  b += `<path d="M38 50 H82 V132 L60 118 L38 132 Z" fill="${t.pri}" stroke="${t.dark}" stroke-width="3"/><path d="M42 54 V120" stroke="${t.lite}" stroke-width="3" opacity=".5"/>`;
  b += `<g transform="translate(60 82)">${crestMark(t === TEAMS.dusk ? 'dusk' : 'dawn', 13)}</g>`;
  b += `<path d="M0 6 Q20 0 30 8 Q40 0 60 4 Q80 0 90 8 Q100 0 120 6 V12 H0 Z" fill="${N.moss}"/>`;
  return P({ body: b });
}
function moonstone(p, state) {
  const t = TEAMS[state];
  const c = t ? t.glow : '#9aa8b4';
  const defs =
    lg(
      p + 'r',
      [
        [0, N.stoneLite],
        [1, N.stone2],
      ],
      0,
      0,
      1,
      1,
    ) +
    rg(p + 'h', [
      [0, c, t ? 0.6 : 0.15],
      [1, c, 0],
    ]);
  let b = `<circle cx="35" cy="44" r="34" fill="url(#${p}h)"/><ellipse cx="35" cy="98" rx="30" ry="3" fill="#000" opacity=".3"/>`;
  b += `<path d="M10 100 L6 40 Q8 8 35 6 Q62 8 64 40 L60 100 Z" fill="url(#${p}r)" stroke="${N.stone2}" stroke-width="3"/>`;
  b += `<path d="M40 30 A14 14 0 1 0 40 58 A11 11 0 1 1 40 30 Z" fill="${c}" ${t ? `stroke="#ffffff" stroke-width="1.5"` : 'opacity=".7"'}/>`;
  b += `<g fill="${c}" opacity="${t ? 1 : 0.5}"><circle cx="20" cy="76" r="2.4"/><circle cx="35" cy="82" r="2.4"/><circle cx="50" cy="76" r="2.4"/></g>`;
  b += `<path d="M6 92 Q20 84 35 92 Q50 84 64 92 V100 H6 Z" fill="${N.moss}"/>`;
  return P({ defs, body: b });
}
function lanternPost(p) {
  const defs =
    rg(p + 'h', [
      [0, '#fff3cc', 0.6],
      [1, '#fff3cc', 0],
    ]) +
    rg(p + 'l', [
      [0, '#ffffff'],
      [1, '#ffd77a'],
    ]);
  return P({
    defs,
    body: `<circle cx="20" cy="26" r="20" fill="url(#${p}h)"/><path d="M20 40 V158" stroke="${N.bark}" stroke-width="6"/><path d="M8 158 H32" stroke="${N.bark}" stroke-width="6" stroke-linecap="round"/><rect x="11" y="16" width="18" height="22" rx="5" fill="url(#${p}l)" stroke="${N.bark}" stroke-width="3"/><path d="M9 16 H31" stroke="${N.bark}" stroke-width="4" stroke-linecap="round"/>`,
  });
}

// backgrounds
function bgSky(p) {
  const defs = lg(p + 'a', [
    [0, '#07101e'],
    [0.6, '#10283a'],
    [1, '#1b3d48'],
  ]);
  let b = `<rect width="1920" height="1080" fill="url(#${p}a)"/>`;
  seed = 42;
  for (let i = 0; i < 160; i++) {
    const x = rnd() * 1920,
      y = rnd() * 640,
      r = 0.6 + rnd() * 1.8;
    b += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="#ffffff" opacity="${f(0.3 + rnd() * 0.6)}"/>`;
  }
  return P({ defs, body: b });
}
function bgMoon(p) {
  const defs =
    rg(p + 'h', [
      [0, N.moon, 0.35],
      [1, N.moon, 0],
    ]) +
    rg(
      p + 'm',
      [
        [0, '#ffffff'],
        [1, '#e3dabb'],
      ],
      'cx="0.4" cy="0.4"',
    );
  return P({
    defs,
    body: `<circle cx="160" cy="160" r="160" fill="url(#${p}h)"/><circle cx="160" cy="160" r="78" fill="url(#${p}m)"/><g fill="#d6cba6" opacity=".7"><circle cx="135" cy="140" r="14"/><circle cx="185" cy="185" r="10"/><circle cx="175" cy="125" r="6"/><circle cx="130" cy="190" r="7"/></g>`,
  });
}
function bgTrees(p) {
  seed = 7;
  let b = '';
  const layer = (col, base, hmin, hmax, n) => {
    for (let i = 0; i < n; i++) {
      const x = (i / n) * 1920 + rnd() * 60,
        h = hmin + rnd() * (hmax - hmin),
        w = 40 + rnd() * 70;
      if (rnd() < 0.5)
        b += `<path d="M${f(x - 8)} ${base} V${f(base - h)} H${f(x + 8)} V${base} Z" fill="${col}"/><ellipse cx="${f(x)}" cy="${f(base - h)}" rx="${f(w)}" ry="${f(w * 0.45)}" fill="${col}"/>`;
      else
        b += `<path d="M${f(x)} ${f(base - h)} Q${f(x + w * 0.6)} ${f(base - h * 0.4)} ${f(x + w * 0.5)} ${base} H${f(x - w * 0.5)} Q${f(x - w * 0.6)} ${f(base - h * 0.4)} ${f(x)} ${f(base - h)} Z" fill="${col}"/>`;
    }
  };
  layer('#173544', 540, 180, 360, 22);
  layer('#0f2733', 540, 100, 240, 28);
  b += `<rect y="500" width="1920" height="40" fill="#0f2733"/>`;
  return P({ body: b });
}
function bgFrame() {
  seed = 99;
  let b = '';
  for (const side of [0, 1])
    for (let i = 0; i < 9; i++) {
      const y = 40 + i * 120 + rnd() * 40,
        x = side ? 1920 - rnd() * 30 : rnd() * 30,
        r = side ? 180 + rnd() * 40 : rnd() * 40 - 20,
        s = 0.7 + rnd() * 0.6;
      b += `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(r)}) scale(${f(s)})"><path d="M0 0 Q60 -30 120 0 Q60 30 0 0 Z" fill="${i % 2 ? '#0b1d16' : '#10291f'}"/><path d="M0 0 H110" stroke="#1d4232" stroke-width="2"/></g>`;
    }
  return P({ body: b });
}

// ---------------------------------------------------------------- fx
const fx = {
  spark: (p) =>
    P({
      body: `<path d="M16 0 Q18 14 32 16 Q18 18 16 32 Q14 18 0 16 Q14 14 16 0 Z" fill="#ffffff"/><circle cx="16" cy="16" r="4" fill="${N.seed}"/>`,
    }),
  hit_burst: () =>
    P({
      body: `<path d="M32 2 L37 22 L56 10 L44 28 L62 34 L42 38 L52 58 L34 44 L26 62 L24 42 L4 48 L18 32 L2 18 L22 22 Z" fill="#ffffff" stroke="${N.seed}" stroke-width="2"/>`,
    }),
  death_puff: () =>
    P({
      body:
        [
          [24, 34, 14],
          [40, 30, 12],
          [32, 20, 10],
          [44, 42, 9],
          [18, 46, 8],
        ]
          .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#c9c2d8" opacity=".75"/>`)
          .join('') +
        `<circle cx="12" cy="18" r="2" fill="#fff"/><circle cx="54" cy="22" r="2.5" fill="#fff"/><circle cx="50" cy="56" r="2" fill="#fff"/>`,
    }),
  glow_halo: (p) =>
    P({
      defs: rg(p + 'h', [
        [0, '#ffffff', 0.9],
        [0.3, '#ffffff', 0.35],
        [1, '#ffffff', 0],
      ]),
      body: `<circle cx="64" cy="64" r="64" fill="url(#${p}h)"/>`,
    }),
  deposit_ring: () =>
    P({
      body: `<circle cx="32" cy="32" r="26" fill="none" stroke="${N.seedGlow}" stroke-width="5"/><circle cx="32" cy="32" r="18" fill="none" stroke="${N.seed}" stroke-width="2" stroke-dasharray="4 6"/>`,
    }),
  wick_smoke: () =>
    P({
      body: `<path d="M16 46 Q8 36 16 28 Q24 20 16 10 Q12 4 18 0" stroke="#b9b3c6" stroke-width="3" fill="none" stroke-linecap="round" opacity=".8"/>`,
    }),
};
const fxTeam = {
  flare_bolt: (p, t) =>
    P({
      defs: lg(
        p + 't',
        [
          [0, t.pri, 0],
          [1, t.glow],
        ],
        0,
        0,
        1,
        0,
      ),
      body: `<path d="M0 12 Q24 2 36 6 L48 12 L36 18 Q24 22 0 12 Z" fill="url(#${p}t)"/><circle cx="38" cy="12" r="6" fill="#ffffff"/>`,
    }),
  transform_burst: (p, t) =>
    P({
      body:
        `<circle cx="48" cy="48" r="30" fill="none" stroke="${t.glow}" stroke-width="6"/>` +
        Array.from({ length: 12 }, (_, i) => {
          const a = (i / 12) * Math.PI * 2;
          return `<path d="M${f(48 + Math.cos(a) * 36)} ${f(48 + Math.sin(a) * 36)} L${f(48 + Math.cos(a) * 46)} ${f(48 + Math.sin(a) * 46)}" stroke="${i % 2 ? t.lite : '#ffffff'}" stroke-width="4" stroke-linecap="round"/>`;
        }).join('') +
        `<circle cx="48" cy="48" r="12" fill="${t.pri}" opacity=".6"/>`,
    }),
};

// ---------------------------------------------------------------- ui
const C = N.cream;
const ui = {
  icon_win_snuff: () =>
    P({
      body: `<path d="M12 30 L16 14 L25 22 L32 8 L39 22 L48 14 L52 30 Z" fill="${C}"/><rect x="12" y="32" width="40" height="5" rx="2" fill="${C}"/><g stroke="${C}" stroke-width="3" stroke-linecap="round"><path d="M18 44 V58 M32 44 V58 M46 44 V58"/></g><path d="M14 58 L50 42" stroke="#e5484d" stroke-width="4" stroke-linecap="round"/>`,
    }),
  icon_win_harvest: () =>
    P({
      body:
        `<rect x="8" y="14" width="48" height="42" rx="12" fill="none" stroke="${C}" stroke-width="4"/>` +
        [
          [22, 28],
          [42, 28],
          [22, 44],
          [42, 44],
        ]
          .map(
            ([x, y], i) =>
              `<circle cx="${x}" cy="${y}" r="6" fill="${i < 3 ? C : 'none'}" stroke="${C}" stroke-width="2"/>`,
          )
          .join('') +
        `<path d="M26 14 Q32 6 38 14" stroke="${C}" stroke-width="3" fill="none"/>`,
    }),
  icon_win_procession: () =>
    P({
      body: `<path d="M6 44 Q6 22 30 22 Q48 22 50 44 Z" fill="${C}"/><circle cx="52" cy="40" r="6" fill="${C}"/><rect x="24" y="10" width="10" height="10" rx="3" fill="${C}"/><path d="M8 54 H50 M42 48 L50 54 L42 60" stroke="${C}" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
    }),
  icon_win_constellation: () =>
    P({
      body:
        `<path d="M14 46 L32 14 L52 42 Z" stroke="${C}" stroke-width="2.5" fill="none" stroke-dasharray="3 4"/>` +
        [
          [14, 46],
          [32, 14],
          [52, 42],
        ]
          .map(
            ([x, y]) =>
              `<path d="M${x} ${y - 9} L${x + 2.5} ${y - 2.5} L${x + 9} ${y} L${x + 2.5} ${y + 2.5} L${x} ${y + 9} L${x - 2.5} ${y + 2.5} L${x - 9} ${y} L${x - 2.5} ${y - 2.5} Z" fill="${C}"/>`,
          )
          .join(''),
    }),
  wick_lit: (p) =>
    P({
      defs: rg(p + 'h', [
        [0, '#ffe6a3', 0.7],
        [1, '#ffe6a3', 0],
      ]),
      body: `<circle cx="16" cy="14" r="14" fill="url(#${p}h)"/><path d="M16 4 Q24 14 16 22 Q8 14 16 4 Z" fill="#ffd166"/><path d="M16 11 Q19 16 16 20 Q13 16 16 11 Z" fill="#ffffff"/><rect x="9" y="24" width="14" height="22" rx="3" fill="${C}"/><path d="M16 22 V26" stroke="${N.shell}" stroke-width="2"/>`,
    }),
  wick_out: () =>
    P({
      body: `<path d="M16 22 Q11 16 16 11 Q21 6 16 1" stroke="#9c97a8" stroke-width="2" fill="none" stroke-linecap="round"/><rect x="9" y="24" width="14" height="22" rx="3" fill="#6f6a78"/><path d="M16 21 V26" stroke="${N.shell}" stroke-width="2"/>`,
    }),
  crest_dusk: () =>
    P({
      body:
        `<circle cx="64" cy="64" r="60" fill="${TEAMS.dusk.dark}" stroke="${TEAMS.dusk.pri}" stroke-width="6"/><g transform="translate(60 64)">${crestMark('dusk', 34)}</g>` +
        [
          [94, 36],
          [100, 84],
          [80, 100],
        ]
          .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${TEAMS.dusk.lite}"/>`)
          .join(''),
    }),
  crest_dawn: () =>
    P({
      body: `<circle cx="64" cy="64" r="60" fill="${TEAMS.dawn.dark}" stroke="${TEAMS.dawn.pri}" stroke-width="6"/><g transform="translate(64 64)">${crestMark('dawn', 36)}</g>`,
    }),
  hud_panel: () =>
    P({
      body: `<path d="M8 0 H472 Q480 0 478 8 L462 64 Q460 72 452 72 H28 Q20 72 18 64 L2 8 Q0 0 8 0 Z" fill="#081018" opacity=".82"/><path d="M8 2 H472" stroke="#ffffff" stroke-opacity=".15" stroke-width="2"/>`,
    }),
  button: () =>
    P({
      body: `<rect x="2" y="6" width="236" height="56" rx="16" fill="#03070b" opacity=".5"/><rect x="2" y="2" width="236" height="54" rx="16" fill="${C}" stroke="#08121c" stroke-width="3"/><path d="M18 12 H222" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity=".7"/>`,
    }),
  button_pressed: () =>
    P({
      body: `<rect x="2" y="8" width="236" height="54" rx="16" fill="#d9d1bb" stroke="#08121c" stroke-width="3"/>`,
    }),
  prompt_jump: () =>
    P({
      body: `<circle cx="24" cy="24" r="21" fill="#3fbf6a" stroke="#08121c" stroke-width="3"/><path d="M15 32 L24 14 L33 32 M18.5 26 H29.5" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
    }),
  prompt_action: () =>
    P({
      body: `<circle cx="24" cy="24" r="21" fill="#e5484d" stroke="#08121c" stroke-width="3"/><path d="M17 13 V35 H26 Q32 35 32 29 Q32 24 26 24 H17 M17 24 H25 Q30 24 30 18.5 Q30 13 25 13 H17" stroke="#fff" stroke-width="3.2" fill="none" stroke-linejoin="round"/>`,
    }),
  logo: (p) =>
    P({
      defs: lg(p + 'g', [
        [0, '#fff3cc'],
        [1, '#ffc477'],
      ]),
      body: `<text x="450" y="150" text-anchor="middle" font-family="Fredoka, 'Trebuchet MS', 'Arial Rounded MT Bold', sans-serif" font-weight="700" font-size="132" letter-spacing="2" fill="url(#${p}g)" stroke="#1c1345" stroke-width="10" paint-order="stroke">Lanternfall</text><g transform="translate(450 30)"><circle r="16" fill="#fff3cc" opacity=".35"/><rect x="-9" y="-11" width="18" height="22" rx="5" fill="#fff3cc" stroke="#1c1345" stroke-width="3"/></g>`,
    }),
};

// ---------------------------------------------------------------- map
const W = 48,
  H = 27,
  TS = 40;
const rows = Array.from({ length: H }, () => Array(W).fill('.'));
// Platforms are 3 rows apart (120 px) so a Glimmer jump (~130 px) reaches the next tier.
const plat = [
  [26, 0, 47, '#'],
  [23, 19, 28, '='],
  [23, 4, 9, '='],
  [20, 10, 16, '='],
  [17, 2, 8, '='],
  [17, 13, 16, '='],
  [14, 18, 29, '#'],
  [11, 11, 16, '='],
  [8, 1, 9, '#'],
  [8, 18, 29, '='],
];
for (const [r, a, b, ch] of plat)
  for (let x = a; x <= b; x++) {
    rows[r][x] = ch;
    rows[r][W - 1 - x] = ch;
  }
const mirror = (o) => ({ ...o, id: o.id.replace('_l', '_r'), x: 1920 - o.x });
const objsL = [
  { id: 'kiln_lance_l', type: 'kiln', kiln: 'lance', x: 560, y: 440 },
  { id: 'kiln_flare_l', type: 'kiln', kiln: 'flare', x: 540, y: 800 },
  { id: 'moonstone_l', type: 'moonstone', x: 220, y: 680 },
  { id: 'pod_floor_l', type: 'seedpod', x: 380, y: 1040 },
  { id: 'pod_mid_l', type: 'seedpod', x: 780, y: 560 },
  { id: 'pod_side_l', type: 'seedpod', x: 260, y: 920 },
  { id: 'lantern_l', type: 'lantern_post', x: 680, y: 1040 },
];
const objects = [
  { id: 'hearth_dusk', type: 'hearth', team: 'dusk', x: 220, y: 320 },
  { id: 'hearth_dawn', type: 'hearth', team: 'dawn', x: 1700, y: 320 },
  { id: 'gate_dusk', type: 'beetle_gate', team: 'dusk', x: 60, y: 1040 },
  { id: 'gate_dawn', type: 'beetle_gate', team: 'dawn', x: 1860, y: 1040 },
  { id: 'kiln_gossamer_c', type: 'kiln', kiln: 'gossamer', x: 960, y: 560 },
  { id: 'moonstone_c', type: 'moonstone', x: 960, y: 320 },
  { id: 'pod_low_c', type: 'seedpod', x: 960, y: 920 },
  { id: 'beetle', type: 'beetle', x: 960, y: 1040, track: [120, 1800] },
  ...objsL,
  ...objsL.map(mirror),
];
const spawns = {
  dusk: {
    matriarch: [220, 100],
    glimmers: [
      [70, 320],
      [370, 320],
      [110, 320],
      [340, 320],
    ],
  },
  dawn: {
    matriarch: [1700, 100],
    glimmers: [
      [1850, 320],
      [1550, 320],
      [1810, 320],
      [1580, 320],
    ],
  },
};
const map = {
  id: 'night_garden',
  name: 'Night Garden',
  tileSize: TS,
  width: W,
  height: H,
  wrapX: true,
  legend: { '.': 'air', '#': 'stone (solid)', '=': 'branch platform (one-way, jump through from below)' },
  tiles: rows.map((r) => r.join('')),
  objects,
  spawns,
  note: 'Object x,y = bottom-centre in px (y is the surface it stands on).',
};

// Compose a posed preview of the map
function preview() {
  let defs = '',
    body = '';
  const add = (part, tx, ty, s = 1, flip = false, w = 0) => {
    defs += part.defs;
    body += `<g transform="translate(${tx} ${ty})${flip ? ` translate(${w * s} 0) scale(-1 1)` : ''} scale(${s})">${part.body}</g>`;
  };
  let n = 0;
  const id = () => `p${n++}_`;
  add(bgSky(id()), 0, 0);
  add(bgMoon(id()), 1380, 30, 0.9);
  add(bgTrees(id()), 0, 540);
  defs +=
    `<symbol id="tS">${tileStone('ts_', false).body}</symbol><symbol id="tT">${tileStone('tt_', true).body}</symbol><symbol id="tP">${tilePlatform('tp_').body}</symbol>` +
    lg('ts_a', [
      [0, N.stoneLite],
      [1, N.stone2],
    ]) +
    lg('tt_a', [
      [0, N.stoneLite],
      [1, N.stone2],
    ]);
  rows.forEach((r, y) =>
    r.forEach((ch, x) => {
      if (ch === '#')
        body += `<use href="${y > 0 && rows[y - 1][x] === '#' ? '#tS' : '#tT'}" x="${x * TS}" y="${y * TS}"/>`;
      if (ch === '=') body += `<use href="#tP" x="${x * TS}" y="${y * TS}"/>`;
    }),
  );
  const kilnState = {
    kiln_lance_l: 'dusk',
    kiln_lance_r: 'dawn',
    kiln_flare_l: 'dusk',
    kiln_flare_r: 'neutral',
    kiln_gossamer_c: 'neutral',
  };
  const stoneState = { moonstone_c: 'dusk', moonstone_l: 'dusk', moonstone_r: 'neutral' };
  for (const o of objects) {
    if (o.type === 'hearth')
      add(hearth(id(), TEAMS[o.team], o.team === 'dusk' ? 7 : 9), o.x - 120, o.y - 200);
    if (o.type === 'kiln') add(kiln(id(), kilnState[o.id], o.kiln), o.x - 50, o.y - 120);
    if (o.type === 'moonstone') add(moonstone(id(), stoneState[o.id]), o.x - 35, o.y - 100);
    if (o.type === 'seedpod') add(seedpod(id(), o.id.includes('mid') ? 1 : 3), o.x - 40, o.y - 80);
    if (o.type === 'lantern_post') add(lanternPost(id()), o.x - 20, o.y - 160);
    if (o.type === 'beetle_gate')
      add(gate(id(), TEAMS[o.team]), o.x - 60, o.y - 200, 1, o.team === 'dawn', 120);
  }
  // posed moment
  const D = TEAMS.dusk,
    A = TEAMS.dawn,
    gs = 0.8,
    ms = 0.9,
    g = (y) => y - 58 * gs;
  add(beetle(id(), 'walk'), 1100, 1040 - 117, 0.9);
  add(bug(id(), A, 'idle'), 1162, 1040 - 117 + 40 - 54 * gs, gs);
  add(bug(id(), D, 'run'), 1430, g(1040), gs, true, 64);
  add(matriarch(id(), D, 'dive'), 860, 600, ms);
  add(bug(id(), A, 'fly', { armor: true, weapon: 'lance' }), 960, 640, gs, true, 64);
  add(bug(id(), D, 'carry'), 290, g(680), gs);
  add(bug(id(), A, 'carry', { gossamer: true }), 1480, g(320), gs, true, 64);
  add(bug(id(), D, 'idle'), 935, g(320), gs);
  add(bug(id(), A, 'run'), 1610, g(680), gs, true, 64);
  add(bug(id(), D, 'shoot', { armor: true, weapon: 'flare' }), 560, 720, gs);
  add(fxTeam.flare_bolt(id(), D), 640, 720, 1);
  add(matriarch(id(), A, 'flap'), 1290, 300, ms, true, 96);
  add(bug(id(), A, 'idle'), 1640, g(1040), gs, true, 64);
  add(bug(id(), D, 'carry'), 760, g(560), gs);
  add(fx.hit_burst(id()), 920, 630, 0.8);
  add(bgFrame(), 0, 0);
  // HUD
  body += `<g transform="translate(720 8)">${ui.hud_panel().body}</g>`;
  body += `<g transform="translate(748 18) scale(.38)">${ui.crest_dusk().body}</g>`;
  body += `<g transform="translate(1124 18) scale(.38)">${ui.crest_dawn().body}</g>`;
  const wl = ui.wick_lit('hw_'),
    wo = ui.wick_out();
  defs += wl.defs;
  [0, 1, 2].forEach(
    (i) =>
      (body += `<g transform="translate(${808 + i * 22} 22) scale(.75)">${i < 2 ? wl.body : wo.body}</g>`),
  );
  [0, 1, 2].forEach(
    (i) =>
      (body += `<g transform="translate(${1088 - i * 22} 22) scale(.75)">${i < 1 ? wl.body : wo.body}</g>`),
  );
  body += `<text x="960" y="52" text-anchor="middle" font-family="'Trebuchet MS',sans-serif" font-size="30" font-weight="700" fill="${N.cream}">3:42</text>`;
  return P({ defs, body });
}

// ---------------------------------------------------------------- write everything
function writeTeamAssets() {
  for (const [tk, t] of Object.entries(TEAMS)) {
    const meta = (role, pose, pivot) => ({
      group: 'characters',
      team: tk,
      role,
      pose,
      pivot,
      worldScale: role === 'matriarch' ? 0.9 : role.startsWith('ember') ? 0.9 : 0.8,
    });
    for (const pose of ['idle', 'flap', 'dive', 'hurt'])
      write(
        `characters/${tk}/matriarch_${pose}.svg`,
        96,
        96,
        matriarch(`m${pose}_`, t, pose),
        meta('matriarch', pose, [50, 90]),
      );
    for (const pose of ['idle', 'run', 'jump', 'carry'])
      write(
        `characters/${tk}/glimmer_${pose}.svg`,
        64,
        64,
        bug(`g${pose}_`, t, pose),
        meta('glimmer', pose, [34, 58]),
      );
    for (const pose of ['run', 'carry'])
      write(
        `characters/${tk}/gossamer_${pose}.svg`,
        64,
        64,
        bug(`s${pose}_`, t, pose, { gossamer: true }),
        meta('gossamer', pose, [34, 58]),
      );
    for (const sw of ['', '_swift']) {
      for (const pose of ['idle', 'fly', 'strike'])
        write(
          `characters/${tk}/ember_lance${sw}_${pose}.svg`,
          64,
          64,
          bug(`l${sw}${pose}_`, t, pose, { armor: true, weapon: 'lance', gossamer: !!sw }),
          meta('ember_lance', pose, [34, 58]),
        );
      for (const pose of ['idle', 'fly', 'shoot'])
        write(
          `characters/${tk}/ember_flare${sw}_${pose}.svg`,
          64,
          64,
          bug(`f${sw}${pose}_`, t, pose, { armor: true, weapon: 'flare', gossamer: !!sw }),
          meta('ember_flare', pose, [34, 58]),
        );
    }
    write(`world/hearth_${tk}.svg`, 240, 200, hearth('h_', t, 0), {
      group: 'world',
      team: tk,
      pivot: [120, 196],
    });
    write(`world/beetle_gate_${tk}.svg`, 120, 200, gate('g_', t), {
      group: 'world',
      team: tk,
      pivot: [60, 200],
    });
    write(`world/moonstone_${tk}.svg`, 70, 100, moonstone('m_', tk), {
      group: 'world',
      team: tk,
      pivot: [35, 100],
    });
    for (const type of ['lance', 'flare', 'gossamer'])
      write(`world/kiln_${tk}_${type}.svg`, 100, 120, kiln('k_', tk, type), {
        group: 'world',
        team: tk,
        pivot: [50, 120],
      });
    write(`fx/flare_bolt_${tk}.svg`, 48, 24, fxTeam.flare_bolt('b_', t), { group: 'fx', team: tk });
    write(`fx/transform_burst_${tk}.svg`, 96, 96, fxTeam.transform_burst('t_', t), { group: 'fx', team: tk });
    write(`ui/crest_${tk}.svg`, 128, 128, ui[`crest_${tk}`](), { group: 'ui', team: tk });
  }
}
writeTeamAssets();
// every team-coloured asset again in each other palette, so sprites follow the Team colours option (AGENTS.md §9)
for (const pal of Object.keys(PALETTES))
  if (pal !== 'classic') {
    palette = pal;
    TEAMS = teamsOf(pal);
    writeTeamAssets();
  }
palette = 'classic';
TEAMS = teamsOf('classic');
for (const type of ['lance', 'flare', 'gossamer'])
  write(`world/kiln_neutral_${type}.svg`, 100, 120, kiln('k_', 'neutral', type), {
    group: 'world',
    team: 'neutral',
    pivot: [50, 120],
  });
write('world/moonstone_neutral.svg', 70, 100, moonstone('m_', 'neutral'), {
  group: 'world',
  team: 'neutral',
  pivot: [35, 100],
});
write('world/beetle_idle.svg', 200, 130, beetle('b_', 'idle'), {
  group: 'world',
  pivot: [100, 128],
  saddle: [100, 40],
});
write('world/beetle_walk.svg', 200, 130, beetle('b_', 'walk'), {
  group: 'world',
  pivot: [100, 128],
  saddle: [100, 40],
});
write('world/seedpod.svg', 80, 80, seedpod('s_'), { group: 'world', pivot: [40, 78] });
for (const n of [0, 1, 2, 3])
  write(`world/seedpod_${n}.svg`, 80, 80, seedpod('s_', n), { group: 'world', pivot: [40, 78], seeds: n });
write('world/glowseed.svg', 24, 24, glowseed('s_'), { group: 'world', pivot: [12, 12] });
write('world/lantern_post.svg', 40, 160, lanternPost('l_'), { group: 'world', pivot: [20, 158] });
write('world/tile_stone.svg', 40, 40, tileStone('t_', false), { group: 'tiles' });
write('world/tile_stone_top.svg', 40, 40, tileStone('t_', true), { group: 'tiles' });
write('world/tile_branch.svg', 40, 16, tilePlatform('t_'), { group: 'tiles' });
write('world/tile_bark.svg', 40, 40, tileBark(), { group: 'tiles' });
write('world/tile_vine.svg', 40, 40, tileVine(), { group: 'tiles' });
write('world/tile_mushroom.svg', 40, 40, tileMushroom('t_'), {
  group: 'tiles',
  desc: "mushroom cap tile '^': bounces whatever lands on it",
});
write('world/wrap_mist.svg', 80, 120, wrapMist('w_'), {
  group: 'world',
  pivot: [40, 120],
  desc: 'mist over a gap that wraps between the bottom and top of the screen',
});
write('bg/sky.svg', 1920, 1080, bgSky('s_'), { group: 'background', parallax: 0 });
write('bg/moon.svg', 320, 320, bgMoon('m_'), { group: 'background', parallax: 0.05 });
write('bg/far_trees.svg', 1920, 540, bgTrees('t_'), { group: 'background', parallax: 0.2 });
write('bg/leaf_frame.svg', 1920, 1080, bgFrame(), { group: 'background', parallax: 0, layer: 'foreground' });
for (const [k, fn] of Object.entries(fx)) {
  const sz = { spark: 32, glow_halo: 128, wick_smoke: 32 }[k] || 64;
  write(`fx/${k}.svg`, sz, k === 'wick_smoke' ? 48 : sz, fn('x_'), { group: 'fx' });
}
const uiSize = {
  icon_win_snuff: [64, 64],
  icon_win_harvest: [64, 64],
  icon_win_procession: [64, 64],
  icon_win_constellation: [64, 64],
  wick_lit: [32, 48],
  wick_out: [32, 48],
  hud_panel: [480, 72],
  button: [240, 64],
  button_pressed: [240, 64],
  prompt_jump: [48, 48],
  prompt_action: [48, 48],
  logo: [900, 200],
};
for (const [k, [w, h]] of Object.entries(uiSize)) write(`ui/${k}.svg`, w, h, ui[k]('u_'), { group: 'ui' });
// maps belong to tools/gen-maps.mjs now: only write the original one into an output folder that has none
fs.mkdirSync(path.join(OUT, 'maps'), { recursive: true });
if (!fs.existsSync(path.join(OUT, 'maps/night_garden.json'))) {
  write('maps/night_garden_preview.svg', 1920, 1080, preview(), { group: 'maps' });
  fs.writeFileSync(path.join(OUT, 'maps/night_garden.json'), JSON.stringify(map, null, 1) + '\n');
} else
  manifest.push({
    id: 'maps.night_garden_preview',
    path: 'maps/night_garden_preview.svg',
    kind: 'svg',
    w: 1920,
    h: 1080,
    group: 'maps',
  });
manifest.push({ id: 'maps.night_garden', path: 'maps/night_garden.json', kind: 'map', group: 'maps' });
fs.writeFileSync(
  path.join(OUT, 'palette.json'),
  JSON.stringify({ teams: TEAMS, neutral: N, palettes: PALETTES }, null, 2) + '\n',
);
// audio entries are appended by gen-sfx.mjs
const sfxManifest = path.join(OUT, 'audio/sfx.json');
if (fs.existsSync(sfxManifest)) manifest.push(...JSON.parse(fs.readFileSync(sfxManifest, 'utf8')));
fs.writeFileSync(
  path.join(OUT, 'manifest.json'),
  JSON.stringify({ game: 'lanternfall', generated: 'tools/gen-assets.mjs', assets: manifest }, null, 1) +
    '\n',
);
console.log(`${manifest.length} assets -> ${OUT}`);
