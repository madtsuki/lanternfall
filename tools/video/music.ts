// A small synthesised score for the films: no samples, deterministic, so a re-render sounds the same.
// Am F C G at 100 bpm: soft pads, a plucked arpeggio, bass, and for the promo a light kick and hat.
const RATE = 44100;
const BPM = 100,
  BEAT = 60 / BPM,
  BAR = BEAT * 4;
export const MUSIC_BEAT = BEAT;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
// A minor: Am, F, C, G (root position triads, around A3)
const CHORDS = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];

let seed = 12345;
const noise = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 31 - 1;
};

function add(buf: Float32Array, at: number, len: number, f: (t: number, i: number) => number) {
  const o = Math.round(at * RATE),
    n = Math.round(len * RATE);
  for (let i = 0; i < n && o + i < buf.length; i++) if (o + i >= 0) buf[o + i] += f(i / RATE, i);
}
const env = (t: number, len: number, a: number, r: number) =>
  Math.min(1, t / a) * Math.min(1, Math.max(0, (len - t) / r));

function pad(L: Float32Array, R: Float32Array, at: number, len: number, notes: number[], vol: number) {
  for (const [k, m] of notes.entries()) {
    for (const [d, pan] of [
      [-0.06, 0.25],
      [0.06, 0.75],
    ] as const) {
      const f = hz(m) * 2 ** (d / 12),
        ph = k * 1.7;
      const voice = (t: number) => {
        let s = 0;
        for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * h * t + ph * h) / (h * h);
        return s * env(t, len, 0.6, 0.9) * vol * (1 + 0.15 * Math.sin(2 * Math.PI * 0.3 * t + k));
      };
      add(L, at, len, (t) => voice(t) * (1 - pan));
      add(R, at, len, (t) => voice(t) * pan);
    }
  }
}
function pluck(L: Float32Array, R: Float32Array, at: number, m: number, vol: number, pan: number) {
  const f = hz(m);
  const v = (t: number) =>
    (Math.sin(2 * Math.PI * f * t) +
      0.35 * Math.sin(4 * Math.PI * f * t) +
      0.1 * Math.sin(6 * Math.PI * f * t)) *
    Math.exp(-t * 7) *
    Math.min(1, t / 0.004) *
    vol;
  add(L, at, 0.8, (t) => v(t) * (1 - pan));
  add(R, at, 0.8, (t) => v(t) * pan);
}
function bass(L: Float32Array, R: Float32Array, at: number, m: number, len: number, vol: number) {
  const f = hz(m);
  const v = (t: number) =>
    (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t)) *
    env(t, len, 0.01, 0.15) *
    Math.exp(-t * 1.2) *
    vol;
  add(L, at, len, v);
  add(R, at, len, v);
}
function kick(L: Float32Array, R: Float32Array, at: number, vol: number) {
  let ph = 0;
  const v = (t: number) => {
    const f = 45 + 85 * Math.exp(-t * 30);
    ph += (2 * Math.PI * f) / RATE;
    return Math.sin(ph) * Math.exp(-t * 9) * vol;
  };
  const buf = new Float32Array(Math.round(0.35 * RATE));
  for (let i = 0; i < buf.length; i++) buf[i] = v(i / RATE);
  add(L, at, 0.35, (_, i) => buf[i]);
  add(R, at, 0.35, (_, i) => buf[i]);
}
function hat(L: Float32Array, R: Float32Array, at: number, vol: number) {
  let prev = 0;
  const v = () => {
    const n = noise();
    const h = n - prev;
    prev = n;
    return h;
  };
  const buf = new Float32Array(Math.round(0.06 * RATE));
  for (let i = 0; i < buf.length; i++) buf[i] = v() * Math.exp((-i / RATE) * 70) * vol;
  add(L, at, 0.06, (_, i) => buf[i] * 0.8);
  add(R, at, 0.06, (_, i) => buf[i]);
}
/** a few feedback delays, a cheap hall */
function reverb(x: Float32Array, wet: number, offset: number) {
  const out = Float32Array.from(x);
  for (const [ms, g] of [
    [89, 0.5],
    [137, 0.45],
    [211, 0.4],
    [293, 0.35],
  ]) {
    const d = Math.round(((ms + offset) / 1000) * RATE),
      y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[i] + (i >= d ? y[i - d] * g : 0);
    for (let i = 0; i < x.length; i++) out[i] += ((y[i] - x[i]) * wet) / 4;
  }
  return out;
}

/** `drumsFrom` seconds: when the beat comes in (Infinity for none); `energy` 0..1 */
export function score(
  secs: number,
  opts: { drumsFrom?: number; energy?: number } = {},
): [Float32Array, Float32Array] {
  seed = 12345;
  const n = Math.ceil((secs + 2) * RATE);
  let L = new Float32Array(n),
    R = new Float32Array(n);
  const e = opts.energy ?? 0.5,
    drums = opts.drumsFrom ?? Infinity;
  const bars = Math.ceil(secs / BAR);
  for (let b = 0; b < bars; b++) {
    const at = b * BAR,
      last = b === bars - 1;
    const ch = last ? CHORDS[0] : CHORDS[b % 4];
    pad(L, R, at, BAR + 0.6, ch, 0.05);
    bass(L, R, at, ch[0] - 12, BEAT * 2, 0.22);
    if (!last) bass(L, R, at + BEAT * 2, ch[0] - 12, BEAT * 2, 0.18);
    // arpeggio: up through the chord and an octave, eighth notes
    const arp = [
      ch[0] + 12,
      ch[1] + 12,
      ch[2] + 12,
      ch[0] + 24,
      ch[2] + 12,
      ch[1] + 12,
      ch[0] + 12,
      ch[1] + 12,
    ];
    const steps = last ? 1 : 8;
    for (let i = 0; i < steps; i++)
      pluck(L, R, at + (i * BEAT) / 2, arp[i], 0.05 + 0.04 * e, 0.3 + 0.4 * (i % 2));
    for (let k = 0; k < 4; k++) {
      const t = at + k * BEAT;
      if (t >= drums && !last) {
        kick(L, R, t, 0.35 * e + 0.1);
        hat(L, R, t + BEAT / 2, 0.06 + 0.06 * e);
      }
    }
  }
  L = reverb(L, 0.5, 0);
  R = reverb(R, 0.5, 13);
  return [L, R];
}
