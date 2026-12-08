// Event-driven SFX and the adaptive music. Audio reacts to domain events; it never touches State.
// Buses: master -> { sfx, ui, music }; volumes come from Options. Every sound gets a little pitch and volume
// variation, is panned by where it happened, and the same sound can't stack more than a few voices deep.
import type { Ev, State } from '../sim/sim';
import { options, onOptions } from './options';
import { Music } from './music';

const MAP: Record<string, string> = {
  jump: 'jump',
  bounce: 'jump',
  flap: 'flap',
  seed_picked: 'seed_pickup',
  deposit: 'seed_deposit',
  transform: 'transform',
  kiln_enter: 'transform',
  strike: 'lance_strike',
  shot: 'flare_shot',
  clash: 'clash',
  block: 'clash',
  beetle_mount: 'beetle_mount',
  tug: 'beetle_tug',
  kiln_claimed: 'kiln_claim',
  stone_lit: 'moonstone_lit',
  moonset: 'moonset',
  overtime: 'moonset',
  report: 'report_marker',
  wick_lost: 'matriarch_death',
  dive: 'dive',
  whiff: 'whiff',
  spawn: 'spawn',
  ping: 'ping',
  dismount: 'dismount',
  deposit_start: 'deposit_start',
};
/** heard only for this screen's own players (they happen all the time) */
const OWN_ONLY = new Set(['spawn', 'deposit_start', 'dismount', 'whiff', 'ping']);
/** never vary these in pitch: they are musical and would sound out of tune */
const TONAL = new Set([
  'win_stinger',
  'lose_stinger',
  'moonset',
  'kiln_claim',
  'moonstone_lit',
  'countdown_tick',
  'countdown_go',
  'alert',
]);
const MAX_VOICES = 3;

// Plain WebAudio, not Howler (AGENTS.md §2 allows either): the mix here is a graph Howler has no place for (sfx, ui and
// music buses under one master, which the generative music and clip recording also plug into), so Howler would sit
// beside this code, not replace it.
export class Sfx {
  private ctx: AudioContext | null = null;
  private buf = new Map<string, AudioBuffer>();
  private master: GainNode | null = null;
  private bus: Record<'sfx' | 'ui' | 'music', GainNode> | null = null;
  private voices = new Map<string, number[]>();
  private lastPlay = new Map<string, number>();
  music: Music | null = null;
  muted = false;

  async init(base: string, ids: string[]) {
    try {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      const mk = () => {
        const g = this.ctx!.createGain();
        g.connect(this.master!);
        return g;
      };
      this.bus = { sfx: mk(), ui: mk(), music: mk() };
      this.music = new Music(this.ctx, this.bus.music);
      onOptions(() => this.levels());
      // a hidden tab goes quiet (and the music stops scheduling notes nobody hears)
      document.addEventListener('visibilitychange', () => this.levels());
      // back from a hidden tab or a locked phone: iOS leaves the context 'interrupted' until it is resumed
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.resume();
      });
      const ctx = this.ctx;
      // one sound that fails to load or decode is one silent sound, never a silent game
      await Promise.all(
        ids.map(async (id) => {
          try {
            const r = await fetch(`${base}audio/sfx/${id}.wav`);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            this.buf.set(id, await ctx.decodeAudioData(await r.arrayBuffer()));
          } catch (e) {
            console.warn(`[audio] ${id} did not load`, e);
          }
        }),
      );
    } catch {
      this.ctx = null;
    }
  }
  /** call from any user gesture: a context made outside one (or interrupted since) starts here */
  resume() {
    const c = this.ctx;
    if (c && c.state !== 'running' && c.state !== 'closed') c.resume().catch(() => {});
  }
  /** everything audible, as a stream (for recording a clip); call the returned stop when done */
  capture(): { stream: MediaStream; stop: () => void } | null {
    if (!this.ctx || !this.master || !this.ctx.createMediaStreamDestination) return null;
    const d = this.ctx.createMediaStreamDestination();
    this.master.connect(d);
    return {
      stream: d.stream,
      stop: () => {
        try {
          this.master!.disconnect(d);
        } catch {
          /* already gone */
        }
      },
    };
  }
  private levels() {
    if (!this.ctx || !this.master || !this.bus) return;
    const t = this.ctx.currentTime,
      on = !this.muted && !document.hidden;
    this.master.gain.setTargetAtTime(on ? options.master * 0.7 : 0, t, 0.05);
    this.bus.sfx.gain.setTargetAtTime(options.sfx, t, 0.05);
    this.bus.ui.gain.setTargetAtTime(options.sfx * 0.8, t, 0.05);
    this.bus.music.gain.setTargetAtTime(options.music * 0.9, t, 0.05);
  }

  /** `pan` -1..1 (left..right of the playfield); `bus` 'ui' for menus */
  play(id: string, vol = 1, rate = 1, pan = 0, bus: 'sfx' | 'ui' = 'sfx') {
    if (!this.ctx || !this.bus) return;
    const b = this.buf.get(id);
    if (!b) return;
    const now = this.ctx.currentTime;
    if ((this.lastPlay.get(id) ?? -1) > now - 0.04) return;
    const live = (this.voices.get(id) ?? []).filter((end) => end > now);
    if (live.length >= MAX_VOICES) return;
    this.lastPlay.set(id, now);
    if (!TONAL.has(id)) {
      rate *= 0.95 + Math.random() * 0.1;
      vol *= 0.9 + Math.random() * 0.15;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    let node: AudioNode = src.connect(g);
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
      node = node.connect(p);
    }
    node.connect(this.bus[bus]);
    src.start();
    live.push(now + b.duration / rate);
    this.voices.set(id, live);
  }
  ui(id: 'ui_select' | 'ui_back') {
    this.play(id, 0.7, 1, 0, 'ui');
  }

  // Flaps fire constantly, so never play the same thing twice: rotate soft whoosh variants,
  // jitter pitch, and ease off the volume when they come in a rapid held-jump stream.
  private flapVariant = 0;
  private lastFlap = -1;
  // Per slot: last flap event tick and last tick a flap was actually heard.
  private flapTicks = new Map<number, { ev: number; heard: number }>();
  private flap(vol: number, slot: unknown, tick: number, pan: number) {
    if (!this.ctx) return;
    if (typeof slot === 'number') {
      // Holding jump against a ceiling re-flaps every tick (vy is zeroed on the bump). Flaps 1-3 ticks
      // apart can't be taps, so while pinned only sound one per natural held-flight beat (~0.3 s).
      const t = this.flapTicks.get(slot) ?? { ev: -999, heard: -999 };
      const pinned = tick - t.ev >= 0 && tick - t.ev <= 3;
      t.ev = tick;
      if (pinned && tick - t.heard < 18) {
        this.flapTicks.set(slot, t);
        return;
      }
      t.heard = tick;
      this.flapTicks.set(slot, t);
      if (pinned) vol *= 0.6;
    }
    const ids = ['flap', 'flap_2', 'flap_3', 'flap_4'].filter((i) => this.buf.has(i));
    if (!ids.length) return;
    this.flapVariant = (this.flapVariant + 1 + Math.floor(Math.random() * (ids.length - 1))) % ids.length;
    const now = this.ctx.currentTime,
      gap = now - this.lastFlap;
    this.lastFlap = now;
    const streak = gap < 0.35 ? 0.7 : 1; // held-jump flapping sits back in the mix
    this.play(ids[this.flapVariant]!, vol * streak, 0.9 + Math.random() * 0.12, pan);
  }

  /** `s`: the state after these events, for panning by position and for pitch that climbs as a hearth fills */
  events(evs: Ev[], local: Set<number>, winnerTeamIsMine: boolean | null, s?: State, sockets = 28) {
    const panOf = (slot: unknown, x?: unknown) => {
      const px =
        typeof x === 'number'
          ? x
          : s && typeof slot === 'number' && s.players[slot]
            ? s.players[slot].x / 256
            : 960;
      return ((px - 960) / 960) * 0.7;
    };
    for (const e of evs) {
      const mine = typeof e.slot === 'number' && local.has(e.slot);
      if (e.e === 'kill') {
        // a Matriarch's death sounds through wick_lost; this is everyone else's
        if (e.form !== 'matriarch') this.play('glimmer_death', 0.75, 1, panOf(e.victim, e.x));
        if (typeof e.by === 'number' && local.has(e.by)) this.play('takedown', 0.8, 1, panOf(e.by));
        continue;
      }
      if (e.e === 'wick_lost') {
        this.play('wick_snuff', 0.6);
        this.play('matriarch_death', 0.9);
        this.music?.duck(0.4, 0.9);
        continue;
      }
      if (e.e === 'win') {
        this.music?.stop(0.6);
        this.play(winnerTeamIsMine === false ? 'lose_stinger' : 'win_stinger');
        continue;
      }
      if (e.e === 'moonset' && this.music) this.music.fast = true;
      const id = MAP[e.e];
      if (!id) continue;
      if ((e.noisy || OWN_ONLY.has(e.e)) && !mine) continue; // only hear your own jumps, flaps, respawns...
      const pan = panOf(e.slot);
      if (id === 'flap') {
        this.flap(mine ? 1 : 0.55, e.slot, e.tick, pan);
        continue;
      }
      if (e.e === 'deposit' && s) {
        // each seed rings a little higher as the hearth fills: the room hears a harvest getting close
        const total = typeof e.total === 'number' ? e.total : 0;
        this.play(id, mine ? 1 : 0.6, 2 ** ((Math.min(1, total / sockets) * 7) / 12), pan);
        continue;
      }
      this.play(id, mine ? 1 : 0.55, 1, pan);
    }
  }
}
