// Generative adaptive music (docs/GDD.md §9): kalimba plucks, a muted marimba bass and a soft synth pad, synthesised
// with WebAudio, no files. Layers come in as the closest race nears its finish; Moonset lifts the tempo from 96 to 128.
// Client-only: it reads race progress from the HUD each frame and never touches State. Uses Math.random freely.

const CHORDS = [
  // vi IV I V in C: A minor, F, C, G (MIDI roots and chord tones)
  { root: 45, tones: [57, 60, 64] },
  { root: 41, tones: [53, 57, 60] },
  { root: 48, tones: [55, 60, 64] },
  { root: 43, tones: [55, 59, 62] },
];
const PENTA = [0, 2, 4, 7, 9]; // C major pentatonic: never clashes over these chords
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

export class Music {
  private ctx: AudioContext;
  out: GainNode;
  private filt: BiquadFilterNode;
  private timer = 0;
  private next = 0;
  private step = 0;
  /** 0..1: how close the nearest win is */
  intensity = 0;
  fast = false;
  dark = false;
  playing = false;
  private padVoices: { o: OscillatorNode[]; g: GainNode }[] = [];

  constructor(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.filt = ctx.createBiquadFilter();
    this.filt.type = 'lowpass';
    this.filt.frequency.value = 2400;
    this.filt.Q.value = 0.4;
    this.filt.connect(this.out).connect(dest);
  }

  start() {
    if (this.playing) return;
    this.playing = true;
    this.step = 0;
    this.next = this.ctx.currentTime + 0.1;
    this.out.gain.cancelScheduledValues(this.ctx.currentTime);
    this.out.gain.setTargetAtTime(1, this.ctx.currentTime, 0.8);
    this.timer = window.setInterval(() => this.schedule(), 40);
  }
  stop(fade = 1.2) {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    this.out.gain.setTargetAtTime(0, this.ctx.currentTime, fade / 3);
    for (const v of this.padVoices) {
      v.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
      for (const o of v.o) o.stop(this.ctx.currentTime + 2);
    }
    this.padVoices = [];
  }
  /** briefly pull the music down under a big sound (a stinger, a snuffed wick) */
  duck(depth = 0.35, secs = 0.8) {
    const t = this.ctx.currentTime,
      g = this.out.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(depth, t + 0.04);
    g.setTargetAtTime(this.playing ? 1 : 0, t + secs, 0.4);
  }

  private schedule() {
    const bpm = this.fast ? 128 : 96,
      eighth = 60 / bpm / 2;
    // darker and more muffled at night, opening up as a win gets close
    this.filt.frequency.setTargetAtTime(
      (this.dark ? 1400 : 2400) + this.intensity * 2600,
      this.ctx.currentTime,
      0.5,
    );
    while (this.next < this.ctx.currentTime + 0.25) {
      this.note(this.step, this.next, eighth);
      this.next += eighth;
      this.step++;
    }
  }

  private note(step: number, t: number, eighth: number) {
    const bar = Math.floor(step / 8),
      beat = step % 8,
      chord = CHORDS[bar % CHORDS.length];
    const I = this.intensity;
    if (beat === 0) this.pad(chord.tones, t, eighth * 8);
    // kalimba: sparse when calm, busier as a win nears; always on the pentatonic so random picks still sound composed
    const density = 0.28 + I * 0.45;
    if (beat === 0 || Math.random() < density * (beat % 2 ? 0.6 : 1)) {
      const oct = Math.random() < 0.25 ? 84 : 72;
      const pick = chord.tones[Math.floor(Math.random() * 3)] % 12;
      const m = Math.random() < 0.55 ? oct + pick : oct + PENTA[Math.floor(Math.random() * PENTA.length)];
      this.kalimba(hz(m), t, 0.11 + Math.random() * 0.04);
    }
    // marimba bass from a third of the way to a win
    if (I > 0.33 && (beat === 0 || beat === 3 || beat === 6))
      this.marimba(hz(chord.root + (beat === 6 ? 7 : 0)), t, 0.22);
    // soft shaker once a team is three-quarters of the way there
    if (I > 0.72) this.shaker(t, beat % 2 ? 0.05 : 0.09);
    // a high counter-line in the last stretch
    if (I > 0.88 && beat % 4 === 2) this.kalimba(hz(96 + PENTA[(bar + beat) % PENTA.length]), t, 0.06);
  }

  private env(t: number, peak: number, a: number, d: number) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    g.connect(this.filt);
    return g;
  }
  private kalimba(f: number, t: number, vol: number) {
    const g = this.env(t, vol, 0.004, 1.1);
    for (const [mul, v] of [
      [1, 1],
      [5.4, 0.18],
    ] as const) {
      // the tine's inharmonic overtone gives the pluck
      const o = this.ctx.createOscillator();
      o.frequency.value = f * mul;
      const gg = this.ctx.createGain();
      gg.gain.value = v;
      o.connect(gg).connect(g);
      o.start(t);
      o.stop(t + 1.2);
    }
  }
  private marimba(f: number, t: number, vol: number) {
    const g = this.env(t, vol, 0.006, 0.45);
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = f;
    o.connect(g);
    o.start(t);
    o.stop(t + 0.5);
  }
  private shaker(t: number, vol: number) {
    const n = Math.floor(this.ctx.sampleRate * 0.06),
      b = this.ctx.createBuffer(1, n, this.ctx.sampleRate),
      d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3;
    const s = this.ctx.createBufferSource();
    s.buffer = b;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6000;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    s.connect(hp).connect(g).connect(this.filt);
    s.start(t);
  }
  private pad(tones: number[], t: number, dur: number) {
    for (const v of this.padVoices) v.g.gain.setTargetAtTime(0, t, 0.4);
    const old = this.padVoices;
    setTimeout(
      () =>
        old.forEach((v) =>
          v.o.forEach((o) => {
            try {
              o.stop();
            } catch {
              /* already stopped */
            }
          }),
        ),
      (t - this.ctx.currentTime + 2) * 1000,
    );
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.035, t + dur * 0.4);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    g.connect(lp).connect(this.filt);
    const os: OscillatorNode[] = [];
    for (const m of tones)
      for (const det of [-7, 7]) {
        const o = this.ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(m - 12);
        o.detune.value = det;
        o.connect(g);
        o.start(t);
        os.push(o);
      }
    this.padVoices = [{ o: os, g }];
  }
}
