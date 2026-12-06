// Event-driven SFX. Audio reacts to domain events; it never touches State.
import type { Ev } from '../sim/sim';

const MAP: Record<string, string> = {
  jump: 'jump', bounce: 'jump', flap: 'flap', seed_picked: 'seed_pickup', deposit: 'seed_deposit', transform: 'transform', kiln_enter: 'transform',
  strike: 'lance_strike', shot: 'flare_shot', clash: 'clash', block: 'clash', beetle_mount: 'beetle_mount', tug: 'beetle_tug',
  kiln_claimed: 'kiln_claim', stone_lit: 'moonstone_lit', moonset: 'moonset', report: 'report_marker', wick_lost: 'matriarch_death',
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

  play(id: string, vol = 1) {
    if (!this.ctx || !this.gain || this.muted) return;
    const b = this.buf.get(id); if (!b) return;
    const now = this.ctx.currentTime;
    if ((this.lastPlay.get(id) ?? -1) > now - 0.05) return;
    this.lastPlay.set(id, now);
    const src = this.ctx.createBufferSource(); src.buffer = b;
    const g = this.ctx.createGain(); g.gain.value = vol;
    src.connect(g).connect(this.gain); src.start();
  }

  events(evs: Ev[], local: Set<number>, winnerTeamIsMine: boolean | null) {
    for (const e of evs) {
      if (e.e === 'kill') { this.play(e.form === 'matriarch' ? 'wick_snuff' : 'glimmer_death', 0.8); continue; }
      if (e.e === 'win') { this.play(winnerTeamIsMine === false ? 'lose_stinger' : 'win_stinger'); continue; }
      const id = MAP[e.e]; if (!id) continue;
      const mine = typeof e.slot === 'number' && local.has(e.slot);
      if (e.noisy && !mine) continue; // only hear your own jumps and flaps
      this.play(id, mine ? 1 : 0.55);
    }
  }
}
