// Procedural placeholder SFX for Lanternfall. Usage: node tools/gen-sfx.mjs [outDir=assets]
// Writes 16-bit mono WAVs + audio/sfx.json (merged into manifest by gen-assets.mjs).
import fs from 'node:fs';
import path from 'node:path';
const OUT = path.resolve(process.argv[2] || 'assets');
const SR = 22050;
let s = 99991; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647 * 2 - 1;

function tone({ dur, f0, f1 = f0, wave = 'sine', a = 0.005, vol = 0.5, curve = 1, vib = 0, lp = 1 }) {
  const n = Math.floor(dur * SR), out = new Float32Array(n);
  let ph = 0, y = 0;
  for (let i = 0; i < n; i++) {
    const k = i / n, fr = f0 + (f1 - f0) * Math.pow(k, curve) + (vib ? Math.sin(i / SR * 2 * Math.PI * 6) * vib : 0);
    ph += fr / SR;
    const p = ph % 1;
    let v = wave === 'sine' ? Math.sin(p * 2 * Math.PI) : wave === 'square' ? (p < 0.5 ? 1 : -1) * 0.6 : wave === 'tri' ? 1 - 4 * Math.abs(p - 0.5) : wave === 'saw' ? (2 * p - 1) * 0.6 : rnd();
    y += lp * (v - y); // one-pole low-pass
    const env = Math.min(1, i / (a * SR)) * Math.pow(1 - k, 1.6);
    out[i] = y * env * vol;
  }
  return out;
}
function mix(len, ...parts) {
  const n = Math.floor(len * SR), out = new Float32Array(n);
  for (const [buf, at = 0] of parts) { const o = Math.floor(at * SR); for (let i = 0; i < buf.length && o + i < n; i++) out[o + i] += buf[i]; }
  return out;
}
const notes = (seq, wave = 'tri', vol = 0.35, d = 0.14) => seq.map((f, i) => [tone({ dur: d * 1.8, f0: f, wave, vol }), i * d]);
function wav(x) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}
const C5 = 523.25, E5 = 659.25, G5 = 783.99, C6 = 1046.5, A4 = 440, F4 = 349.23, D4 = 293.66, B3 = 246.94;
const SFX = {
  jump:            ['Glimmer jump',              () => tone({ dur: 0.12, f0: 320, f1: 640, wave: 'square', vol: 0.25 })],
  flap:            ['Wing flap (Matriarch/Ember)', () => mix(0.12, [tone({ dur: 0.1, f0: 0, wave: 'noise', vol: 0.4, lp: 0.15 })], [tone({ dur: 0.08, f0: 200, f1: 140, vol: 0.3 })])],
  seed_pickup:     ['Pick up a glowseed',        () => mix(0.25, ...notes([E5, C6], 'sine', 0.35, 0.06))],
  seed_deposit:    ['Seed into hearth socket',   () => mix(0.45, ...notes([G5, C6, E5 * 2], 'tri', 0.3, 0.07))],
  transform:       ['Glimmer becomes Ember',     () => mix(0.7, [tone({ dur: 0.5, f0: 180, f1: 900, wave: 'saw', vol: 0.25, lp: 0.3 })], ...notes([C5, E5, G5, C6], 'tri', 0.25, 0.09).map(([b, t]) => [b, t + 0.2]))],
  lance_strike:    ['Lance thrust',              () => mix(0.2, [tone({ dur: 0.08, f0: 0, wave: 'noise', vol: 0.45, lp: 0.5 })], [tone({ dur: 0.15, f0: 1100, f1: 220, wave: 'square', vol: 0.2 })])],
  flare_shot:      ['Flare bolt fired',          () => mix(0.35, [tone({ dur: 0.3, f0: 1400, f1: 260, wave: 'sine', vol: 0.4, curve: 0.5 })], [tone({ dur: 0.1, f0: 0, wave: 'noise', vol: 0.3, lp: 0.3 })])],
  clash:           ['Two lances bounce',         () => mix(0.4, [tone({ dur: 0.35, f0: 1500, wave: 'square', vol: 0.18 })], [tone({ dur: 0.35, f0: 1532, wave: 'square', vol: 0.18 })], [tone({ dur: 0.05, f0: 0, wave: 'noise', vol: 0.4 })])],
  glimmer_death:   ['Glimmer/Ember dies',        () => mix(0.4, [tone({ dur: 0.3, f0: 700, f1: 90, wave: 'square', vol: 0.22 })], [tone({ dur: 0.2, f0: 0, wave: 'noise', vol: 0.25, lp: 0.2 }), 0.05])],
  matriarch_death: ['Matriarch loses a wick',    () => mix(1.0, [tone({ dur: 0.9, f0: 420, f1: 55, wave: 'saw', vol: 0.3, lp: 0.2 })], [tone({ dur: 0.6, f0: 0, wave: 'noise', vol: 0.3, lp: 0.08 }), 0.1])],
  wick_snuff:      ['Wick goes out (HUD)',       () => tone({ dur: 0.45, f0: 0, wave: 'noise', vol: 0.4, lp: 0.05 })],
  beetle_step:     ['Lamp Beetle footstep',      () => tone({ dur: 0.12, f0: 110, f1: 60, vol: 0.6 })],
  beetle_mount:    ['Mount the beetle',          () => mix(0.3, ...notes([A4, E5], 'tri', 0.3, 0.08))],
  beetle_tug:      ['Tug-of-war on the beetle',  () => tone({ dur: 1.5, f0: 180, f1: 360, wave: 'saw', vol: 0.18, lp: 0.15, vib: 20 })],
  kiln_claim:      ['Matriarch claims a kiln',   () => mix(0.6, [tone({ dur: 0.5, f0: C5, wave: 'tri', vol: 0.2 })], [tone({ dur: 0.5, f0: E5, wave: 'tri', vol: 0.2 })], [tone({ dur: 0.5, f0: G5, wave: 'tri', vol: 0.2 })])],
  moonstone_lit:   ['Moonstone lights up',       () => mix(1.2, [tone({ dur: 1.2, f0: 220, wave: 'sine', vol: 0.3, vib: 3, a: 0.2 })], [tone({ dur: 1.1, f0: 330, wave: 'sine', vol: 0.2, vib: 3, a: 0.3 }), 0.1])],
  countdown_tick:  ['Countdown tick',            () => tone({ dur: 0.06, f0: 1000, vol: 0.4 })],
  countdown_go:    ['Match start',               () => tone({ dur: 0.35, f0: 1320, wave: 'square', vol: 0.22 })],
  moonset:         ['Moonset (sudden death)',    () => mix(1.6, ...notes([G5, E5, C5, G5 / 2], 'saw', 0.18, 0.3))],
  win_stinger:     ['Victory stinger',           () => mix(1.4, ...notes([C5, E5, G5, C6, G5, C6], 'tri', 0.3, 0.12))],
  lose_stinger:    ['Defeat stinger',            () => mix(1.4, ...notes([A4, F4, D4, B3], 'tri', 0.3, 0.22))],
  ui_select:       ['Menu select',               () => tone({ dur: 0.05, f0: 1500, vol: 0.3 })],
  ui_back:         ['Menu back',                 () => tone({ dur: 0.07, f0: 900, f1: 600, vol: 0.3 })],
  report_marker:   ['Bug-report marker saved',   () => mix(0.3, ...notes([C6, G5], 'sine', 0.3, 0.08))],
};
fs.mkdirSync(path.join(OUT, 'audio/sfx'), { recursive: true });
const list = [];
for (const [id, [desc, fn]] of Object.entries(SFX)) {
  const x = fn();
  fs.writeFileSync(path.join(OUT, `audio/sfx/${id}.wav`), wav(x));
  list.push({ id: `audio.sfx.${id}`, path: `audio/sfx/${id}.wav`, kind: 'wav', group: 'audio', desc, seconds: +(x.length / SR).toFixed(2) });
}
fs.writeFileSync(path.join(OUT, 'audio/sfx.json'), JSON.stringify(list, null, 1));
console.log(`${list.length} sfx`);
