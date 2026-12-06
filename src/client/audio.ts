// Event-driven SFX. Audio reacts to domain events; it never touches State.
import type { Ev } from '../sim/sim';

const MAP: Record<string, string> = {
  jump: 'jump', bounce: 'jump', flap: 'flap', seed_picked: 'seed_pickup', deposit: 'seed_deposit', transform: 'transform', kiln_enter: 'transform',
  strike: 'lance_strike', shot: 'flare_shot', clash: 'clash', block: 'clash', beetle_mount: 'beetle_mount', tug: 'beetle_tug',
  kiln_claimed: 'kiln_claim', stone_lit: 'moonstone_lit', moonset: 'moonset', overtime: 'moonset', report: 'report_marker', wick_lost: 'matriarch_death',
};

export class Sfx {
  private ctx: AudioContext | null = null;
  private buf = new Map<string, AudioBuffer>();
  private gain: GainNode | null = null;
  private lastPlay = new Map<string, number>();
  muted = false;

  async init(base: string, ids: string[]) {
    try {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0.55; this.gain.connect(this.ctx.destination);
      await Promise.all(ids.map(async (id) => {
        const r = await fetch(`${base}audio/sfx/${id}.wav`);
        this.buf.set(id, await this.ctx!.decodeAudioData(await r.arrayBuffer()));
      }));
    } catch { this.ctx = null; }
  }
  resume() { void this.ctx?.resume(); }

  play(id: string, vol = 1, rate = 1) {
    if (!this.ctx || !this.gain || this.muted) return;
    const b = this.buf.get(id); if (!b) return;
    const now = this.ctx.currentTime;
    if ((this.lastPlay.get(id) ?? -1) > now - 0.05) return;
    this.lastPlay.set(id, now);
    const src = this.ctx.createBufferSource(); src.buffer = b; src.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = vol;
    src.connect(g).connect(this.gain); src.start();
  }

  // Flaps fire constantly, so never play the same thing twice: rotate soft whoosh variants,
  // jitter pitch, and ease off the volume when they come in a rapid held-jump stream.
  private flapVariant = 0;
  private lastFlap = -1;
  // Per slot: last flap event tick and last tick a flap was actually heard.
  private flapTicks = new Map<number, { ev: number; heard: number }>();
  private flap(vol: number, slot: unknown, tick: number) {
    if (!this.ctx) return;
    if (typeof slot === 'number') {
      // Holding jump against a ceiling re-flaps every tick (vy is zeroed on the bump). Flaps 1-3 ticks
      // apart can't be taps, so while pinned only sound one per natural held-flight beat (~0.3 s).
      const t = this.flapTicks.get(slot) ?? { ev: -999, heard: -999 };
      const pinned = tick - t.ev >= 0 && tick - t.ev <= 3;
      t.ev = tick;
      if (pinned && tick - t.heard < 18) { this.flapTicks.set(slot, t); return; }
      t.heard = tick; this.flapTicks.set(slot, t);
      if (pinned) vol *= 0.6;
    }
    const ids = ['flap', 'flap_2', 'flap_3', 'flap_4'].filter((i) => this.buf.has(i));
    if (!ids.length) return;
    this.flapVariant = (this.flapVariant + 1 + Math.floor(Math.random() * (ids.length - 1))) % ids.length;
    const now = this.ctx.currentTime, gap = now - this.lastFlap;
    this.lastFlap = now;
    const streak = gap < 0.35 ? 0.7 : 1; // held-jump flapping sits back in the mix
    this.play(ids[this.flapVariant]!, vol * streak * (0.85 + Math.random() * 0.2), 0.9 + Math.random() * 0.22);
  }

  events(evs: Ev[], local: Set<number>, winnerTeamIsMine: boolean | null) {
    for (const e of evs) {
      if (e.e === 'kill') { this.play(e.form === 'matriarch' ? 'wick_snuff' : 'glimmer_death', 0.8); continue; }
      if (e.e === 'win') { this.play(winnerTeamIsMine === false ? 'lose_stinger' : 'win_stinger'); continue; }
      const id = MAP[e.e]; if (!id) continue;
      const mine = typeof e.slot === 'number' && local.has(e.slot);
      if (e.noisy && !mine) continue; // only hear your own jumps and flaps
      if (id === 'flap') { this.flap(mine ? 1 : 0.55, e.slot, e.tick); continue; }
      this.play(id, mine ? 1 : 0.55);
    }
  }
}
