// GGPO-style rollback session (AGENTS.md §2). Transport-agnostic: it sends C2S messages through a callback and
// is fed S2C 'in' messages. Bots run inside the session on every peer, rewound with the state, so only human
// inputs travel. The log is written for *confirmed* ticks only, so it is the same log the relay writes.
import { World, makeWorld } from '../sim/world';
import { State, Ev, createState, step, hashState, cloneState, TEAM } from '../sim/sim';
import { Bot, BotMem } from '../ai/bot';
import type { Header, LogLine } from './match';
import { C2S, DEFAULT_DELAY, MAX_ROLLBACK } from './protocol';

const HASH_EVERY = 60;

export interface SessionOpts { delay?: number; maxRollback?: number; send: (m: C2S) => void }
export interface NetStats { rollbacks: number; maxDepth: number; stalls: number; slowed: number; advantage: number; confirmed: number }

interface Snap { s: State; bots: (BotMem | null)[] }

export class RollbackSession {
  readonly w: World;
  readonly s: State;
  readonly bots: (Bot | null)[];
  readonly log: LogLine[] = [];
  readonly delay: number;
  readonly maxRollback: number;
  readonly stats: NetStats = { rollbacks: 0, maxDepth: 0, stalls: 0, slowed: 0, advantage: 0, confirmed: 0 };
  /** the confirmed result: set once the winning tick has every player's real input */
  ended = false;
  /** called whenever a confirmed tick produces a hash line, for checksum exchange */
  onHash: (tick: number, h: string) => void = () => {};

  private readonly human: boolean[];
  private readonly isLocal: boolean[];
  private readonly inp: number[][];   // [slot][tick] real input, holes = not yet known
  private readonly used: number[][];  // [slot][tick] what the sim actually used (real or predicted)
  private readonly known: number[];   // [slot] highest tick with every input up to it known
  private readonly newest: number[];  // [slot] highest tick with any input
  private readonly snaps = new Map<number, Snap>(); // state *after* tick t (0 = start)
  private readonly evs = new Map<number, Ev[]>();
  private rollTo = Infinity;
  private logged = 0;
  private lastMask: number[];
  private remoteAdv = 0;
  private frames = 0;
  private readonly send: (m: C2S) => void;

  constructor(readonly header: Header, local: number[], opts: SessionOpts) {
    this.w = makeWorld();
    this.s = createState(this.w, header.slots, header.seed);
    this.bots = header.slots.map((sl, i) => sl.kind === 'bot' ? new Bot(i, sl.bot ?? 'opportunist', sl.tier ?? 'silver', header.seed) : null);
    this.delay = opts.delay ?? DEFAULT_DELAY;
    this.maxRollback = opts.maxRollback ?? MAX_ROLLBACK;
    this.send = opts.send;
    const n = header.slots.length;
    this.human = header.slots.map((sl) => sl.kind === 'human');
    this.isLocal = header.slots.map((_, i) => local.includes(i));
    this.inp = header.slots.map(() => []);
    this.used = header.slots.map(() => []);
    this.known = new Array(n).fill(0);
    this.newest = new Array(n).fill(0);
    this.lastMask = new Array(n).fill(-1);
    this.log.push(header);
    this.snaps.set(0, this.snap());
    // the first `delay` ticks of every local player are empty, and everyone knows it
    for (const slot of local) { for (let t = 1; t <= this.delay; t++) this.put(slot, t, 0); this.send({ t: 'in', s: slot, f: 1, b: new Array(this.delay).fill(0) }); }
  }

  get local(): number[] { return this.isLocal.flatMap((l, i) => l ? [i] : []); }

  /** lowest tick for which every human input is known */
  confirmed(): number {
    let c = Infinity;
    for (let i = 0; i < this.known.length; i++) if (this.human[i]) c = Math.min(c, this.known[i]);
    return c === Infinity ? this.s.tick + this.delay : c;
  }

  /** feed a remote 'in' message (from the relay or a P2P peer) */
  receive(m: { s: number; f: number; b: number[]; a?: number }) {
    if (!this.human[m.s] || this.isLocal[m.s]) return;
    for (let i = 0; i < m.b.length; i++) {
      const t = m.f + i;
      if (this.inp[m.s][t] !== undefined) continue;
      this.put(m.s, t, m.b[i]);
      if (t <= this.s.tick && this.used[m.s][t] !== m.b[i]) this.rollTo = Math.min(this.rollTo, t);
    }
    if (typeof m.a === 'number') this.remoteAdv = m.a;
  }

  /**
   * Advance one frame. `local` gives this frame's mask for each local slot. Returns the frontier tick's events,
   * or [] when stalled (too far ahead of a remote player) or the match is over.
   */
  tick(local: (slot: number) => number): Ev[] {
    this.frames++;
    this.applyRollback();
    if (this.s.winner >= 0) { this.confirm(); return []; }
    const T = this.s.tick + 1;
    if (T - this.confirmed() > this.maxRollback) { this.stats.stalls++; this.confirm(); return []; }
    // time sync: if we run ahead of the remote side, give up a frame now and then so rollbacks stay shallow
    const adv = this.advantage();
    this.stats.advantage = adv;
    if ((adv - this.remoteAdv) / 2 >= 1.5 && this.frames % 8 === 0) { this.stats.slowed++; this.confirm(); return []; }
    for (const slot of this.local) {
      const t = T + this.delay;
      this.put(slot, t, local(slot));
      this.send({ t: 'in', s: slot, f: t, b: [this.inp[slot][t]], a: adv });
    }
    const ev = this.simulate(T);
    this.confirm();
    return ev;
  }

  /** true when the remote side runs well ahead of us (say after this tab was hidden): run an extra frame */
  catchUp(): boolean { return this.s.winner < 0 && (this.remoteAdv - this.advantage()) / 2 >= 2; }

  /** frames we are ahead of the slowest remote human, as far as we can see */
  private advantage(): number {
    let r = Infinity;
    for (let i = 0; i < this.newest.length; i++) if (this.human[i] && !this.isLocal[i]) r = Math.min(r, this.newest[i] - this.delay);
    return r === Infinity ? 0 : this.s.tick - r;
  }

  private put(slot: number, t: number, b: number) {
    this.inp[slot][t] = b;
    if (t > this.newest[slot]) this.newest[slot] = t;
    while (this.inp[slot][this.known[slot] + 1] !== undefined) this.known[slot]++;
  }

  private predict(slot: number, t: number): number {
    const real = this.inp[slot][t];
    if (real !== undefined) return real;
    return this.inp[slot][Math.min(this.known[slot], t)] ?? 0; // repeat the last input we know
  }

  private simulate(t: number): Ev[] {
    const { s, w } = this;
    const masks = this.human.map((h, i) => h ? this.predict(i, t) : this.bots[i]!.act(s, w));
    for (let i = 0; i < masks.length; i++) this.used[i][t] = masks[i];
    const ev = step(s, masks, w);
    this.evs.set(t, ev);
    this.snaps.set(t, this.snap());
    const keep = Math.min(this.logged, t - this.maxRollback - 2);
    for (const k of this.snaps.keys()) if (k < keep) { this.snaps.delete(k); this.evs.delete(k); }
    return ev;
  }

  private snap(): Snap { return { s: cloneState(this.s), bots: this.bots.map((b) => b?.save() ?? null) }; }

  private restore(t: number) {
    const sn = this.snaps.get(t);
    if (!sn) throw new Error(`rollback to ${t} but no snapshot (frontier ${this.s.tick}, logged ${this.logged})`);
    const c = cloneState(sn.s);
    for (const k of Object.keys(c) as (keyof State)[]) (this.s as unknown as Record<string, unknown>)[k] = c[k];
    sn.bots.forEach((m, i) => { if (m) this.bots[i]!.load(m); });
  }

  private applyRollback() {
    if (this.rollTo === Infinity) return;
    const from = this.rollTo, frontier = this.s.tick;
    this.rollTo = Infinity;
    if (from > frontier) return;
    this.restore(from - 1);
    for (let t = from; t <= frontier; t++) this.simulate(t);
    this.stats.rollbacks++;
    this.stats.maxDepth = Math.max(this.stats.maxDepth, frontier - from + 1);
  }

  /** append every newly confirmed tick to the log, exactly as Match does for a local game */
  private confirm() {
    const c = Math.min(this.confirmed(), this.s.tick);
    for (let t = this.logged + 1; t <= c && !this.ended; t++) {
      for (let i = 0; i < this.used.length; i++) {
        const b = this.used[i][t];
        if (b !== this.lastMask[i]) { this.log.push({ t: 'input', tick: t, slot: i, b }); this.lastMask[i] = b; }
      }
      for (const e of this.evs.get(t) ?? []) {
        if (e.noisy) continue;
        if (e.e === 'report') this.log.push({ t: 'marker', tick: t, slot: e.slot as number, kind: 'report' });
        else this.log.push({ t: 'ev', ...e });
      }
      const st = this.snaps.get(t)!.s;
      if (t % HASH_EVERY === 0) { const h = hashState(st); this.log.push({ t: 'hash', tick: t, h }); this.onHash(t, h); }
      if (st.winner >= 0) { this.log.push({ t: 'end', tick: t, winner: TEAM[st.winner], by: st.winBy, hash: hashState(st) }); this.ended = true; }
      this.logged = t;
    }
    this.stats.confirmed = this.logged;
  }

  mark(slot: number, kind: string, note?: string) { this.log.push({ t: 'marker', tick: this.s.tick, slot, kind, note }); }
  ndjson(): string { return this.log.map((l) => JSON.stringify(l)).join('\n') + '\n'; }
}
