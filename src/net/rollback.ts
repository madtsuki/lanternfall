// GGPO-style rollback session (AGENTS.md §2). Transport-agnostic: it sends C2S messages through a callback and
// is fed S2C 'in' messages. Bots run inside the session on every peer, rewound with the state, so only human
// inputs travel. The log is written for *confirmed* ticks only, so it is the same log the relay writes.
// Slots can change hands mid-match (docs/GDD.md §12): a handover names the tick, and every peer applies it there.
import { World, worldFor } from '../sim/world';
import { State, Ev, createState, step, hashState, cloneState, TEAM } from '../sim/sim';
import { Bot, BotMem } from '../ai/bot';
import type { Header, LogLine } from './match';
import { C2S, DEFAULT_DELAY, MAX_ROLLBACK, HANDOVER_MARGIN, Past } from './protocol';
import { ALL_BITS } from '../sim/bits';
import { Handovers, freshBot } from './handover';

const CLOCK_EVERY = 15;
/** a `net` diagnostics line every this many confirmed ticks (AGENTS.md §4) */
const NET_EVERY = 600;

export interface SessionOpts {
  delay?: number;
  maxRollback?: number;
  send: (m: C2S) => void;
  /**
   * Frames a tick that no remote human's input gates stays unconfirmed (so unlogged, unhashed, snapshot kept): the relay
   * schedules a handover HANDOVER_MARGIN ticks ahead of what it has heard from this screen, so a handover that arrives
   * inside this window can still be rolled back to. Default HANDOVER_MARGIN.
   */
  handoverMargin?: number;
}
export interface NetStats {
  rollbacks: number;
  maxDepth: number;
  stalls: number;
  slowed: number;
  advantage: number;
  confirmed: number;
}

interface Snap {
  s: State;
  bots: (BotMem | null)[];
}

export class RollbackSession {
  readonly w: World;
  readonly s: State;
  readonly bots: (Bot | null)[];
  readonly log: LogLine[] = [];
  readonly delay: number;
  readonly maxRollback: number;
  readonly stats: NetStats = { rollbacks: 0, maxDepth: 0, stalls: 0, slowed: 0, advantage: 0, confirmed: 0 };
  readonly handovers: Handovers;
  /** the confirmed result: set once the winning tick has every player's real input */
  ended = false;
  /**
   * Set when this session can no longer match the room: a handover arrived for a tick it had already confirmed (logged
   * and hashed with the old controller). It keeps running best-effort from its last confirmed tick; its log has a
   * 'desync' marker and its later hashes will differ from the relay's, which is how the relay learns of it.
   */
  desynced: { tick: number; note: string } | null = null;
  onDesync: (tick: number, note: string) => void = () => {};
  /** diagnostics only (rollback depth, stalls...), one line per NET_EVERY confirmed ticks: kept out of `log`, which is the same on every peer */
  readonly net: Extract<LogLine, { t: 'net' }>[] = [];
  /** called whenever a confirmed tick produces a hash line, for checksum exchange */
  onHash: (tick: number, h: string) => void = () => {};

  private readonly isLocal: boolean[];
  private readonly inp: number[][]; // [slot][tick] real input, holes = not yet known
  private readonly used: number[][]; // [slot][tick] what the sim actually used (real, predicted or bot)
  private readonly known: number[]; // [slot] every tick up to here is covered: input known, or a bot played it
  private readonly newest: number[]; // [slot] highest tick with any input
  private readonly next: number[]; // [slot] next tick this peer still has to send for a local slot
  private readonly snaps = new Map<number, Snap>(); // state *after* tick t (0 = start)
  private readonly evs = new Map<number, Ev[]>();
  private rollTo = Infinity;
  private logged = 0;
  private lastMask: number[];
  private remoteAdv = 0;
  private frames = 0;
  private readonly hashEvery: number;
  private readonly margin: number;
  private readonly simAt: number[] = []; // [tick] the frame this screen first simulated it on
  /** joined mid-match: the room's frontier then, and when (wall clock, for pacing only: never read by the sim) */
  private joinedAt = 0;
  private joinedMs = 0;
  private readonly send: (m: C2S) => void;

  constructor(
    readonly header: Header,
    local: number[],
    opts: SessionOpts,
  ) {
    this.w = worldFor(header.map, header.tune);
    this.s = createState(this.w, header.slots, header.seed);
    this.bots = header.slots.map((sl, i) =>
      sl.kind === 'bot' ? new Bot(i, sl.bot ?? 'opportunist', sl.tier ?? 'silver', header.seed) : null,
    );
    this.handovers = new Handovers(header.slots.map((sl) => sl.kind === 'human'));
    this.delay = opts.delay ?? DEFAULT_DELAY;
    this.maxRollback = opts.maxRollback ?? MAX_ROLLBACK;
    this.margin = opts.handoverMargin ?? HANDOVER_MARGIN;
    this.hashEvery = header.hashEvery > 0 ? header.hashEvery : 60;
    this.send = opts.send;
    const n = header.slots.length;
    this.isLocal = header.slots.map((_, i) => local.includes(i));
    this.inp = header.slots.map(() => []);
    this.used = header.slots.map(() => []);
    this.known = new Array(n).fill(0);
    this.newest = new Array(n).fill(0);
    this.next = new Array(n).fill(1);
    this.lastMask = new Array(n).fill(-1);
    this.log.push(header);
    this.snaps.set(0, this.snap());
    // the first `delay` ticks of every local player are empty, and everyone knows it
    for (const slot of local) {
      for (let t = 1; t <= this.delay; t++) this.put(slot, t, 0);
      this.next[slot] = this.delay + 1;
      this.send({ t: 'in', s: slot, f: 1, b: new Array(this.delay).fill(0) });
    }
  }

  /**
   * Joined mid-match: take every handover and human input the relay holds. The match then replays from tick 1 as fast
   * as the caller runs tick() (see behind()), so this screen's log is the whole match, the same as everyone else's.
   */
  preload(past: Past) {
    for (const h of past.hand) this.handovers.add(h);
    past.runs.forEach((runs, slot) => {
      for (const [f, n, b] of runs)
        for (let t = f; t < f + n; t++) if (this.inp[slot][t] === undefined) this.put(slot, t, b);
    });
    this.joinedAt = past.at;
    this.joinedMs = Date.now();
  }

  /** ticks this screen still has to replay to reach the room (0 once caught up): run extra frames while it is above 0 */
  behind(): number {
    if (this.s.winner >= 0) return 0;
    let target = this.joinedAt ? this.joinedAt + Math.floor(((Date.now() - this.joinedMs) * 60) / 1000) : 0;
    for (let i = 0; i < this.newest.length; i++)
      if (!this.isLocal[i] && this.handovers.humanAt(i, this.s.tick + 1))
        target = Math.max(target, this.newest[i] - this.delay);
    return Math.max(0, Math.min(target, this.confirmed() + this.maxRollback) - this.s.tick);
  }

  get local(): number[] {
    return this.isLocal.flatMap((l, i) => (l ? [i] : []));
  }

  /** lowest tick for which every human input is known */
  confirmed(): number {
    let c = Infinity;
    for (let i = 0; i < this.known.length; i++) c = Math.min(c, this.coverage(i));
    return c === Infinity ? this.s.tick + this.delay : c;
  }

  /** highest tick up to which `slot` needs nothing more: its inputs are known, or a bot plays those ticks */
  private coverage(slot: number): number {
    let k = this.known[slot];
    for (;;) {
      const t = k + 1;
      if (this.handovers.humanAt(slot, t)) {
        if (this.inp[slot][t] === undefined) break;
        k = t;
        continue;
      }
      const h = this.handovers.nextHuman(slot, t);
      if (h === Infinity) return Infinity;
      k = h - 1;
    }
    this.known[slot] = k;
    return k;
  }

  /**
   * A slot changes hands at tick `at` (the relay picked it). `local` says whether this peer now sends its inputs.
   * If this peer already simulated that tick with the old controller, it rolls back to it.
   */
  schedule(slot: number, human: boolean, at: number, local: boolean, note?: string) {
    this.handovers.add({ tick: at, slot, human, note });
    if (human) {
      this.isLocal[slot] = local;
      if (local) this.next[slot] = Math.max(this.next[slot], at);
    }
    if (at > this.s.tick) return;
    if (at <= this.logged) {
      // too late: those ticks are already in the log (and their hashes sent) as the old controller played them
      this.flagDesync(
        at,
        `handover of slot ${slot} at tick ${at} arrived after tick ${this.logged} was confirmed`,
      );
      if (this.logged >= this.s.tick) return;
      at = this.logged + 1;
    }
    this.rollTo = Math.min(this.rollTo, at);
  }

  private flagDesync(tick: number, note: string) {
    if (this.desynced) return;
    this.desynced = { tick, note };
    this.log.push({ t: 'marker', tick, slot: -1, kind: 'desync', note });
    this.onDesync(tick, note);
  }

  /** feed a remote 'in' message (from the relay or a P2P peer) */
  receive(m: { s: number; f: number; b: number[]; a?: number }) {
    if (this.isLocal[m.s]) return;
    for (let i = 0; i < m.b.length; i++) {
      const t = m.f + i;
      if (this.inp[m.s][t] !== undefined) continue;
      this.put(m.s, t, m.b[i]);
      if (t <= this.s.tick && this.handovers.humanAt(m.s, t) && this.used[m.s][t] !== this.inp[m.s][t])
        this.rollTo = Math.min(this.rollTo, t);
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
    // events a rollback revealed (a takedown a late input caused) come out with this frame's, so they are seen and heard
    const late = this.late;
    this.late = [];
    if (this.frames % CLOCK_EVERY === 0) this.send({ t: 'clk', f: this.s.tick });
    if (this.s.winner >= 0) {
      this.confirm();
      return late;
    }
    const T = this.s.tick + 1;
    if (T - this.confirmed() > this.maxRollback) {
      this.stats.stalls++;
      this.confirm();
      return late;
    }
    // time sync: if we run ahead of the remote side, give up a frame now and then so rollbacks stay shallow
    const adv = this.advantage();
    this.stats.advantage = adv;
    if ((adv - this.remoteAdv) / 2 >= 1.5 && this.frames % 8 === 0) {
      this.stats.slowed++;
      this.confirm();
      return late;
    }
    const t = T + this.delay;
    for (const slot of this.local) {
      if (!this.handovers.humanAt(slot, t) || this.next[slot] > t) continue;
      // a slot this peer just took over starts at its handover tick: anything before this frame is empty
      const f = this.next[slot],
        b: number[] = [];
      for (let k = f; k < t; k++) {
        if (this.inp[slot][k] === undefined) this.put(slot, k, 0);
        b.push(this.inp[slot][k]);
      }
      this.put(slot, t, local(slot));
      b.push(this.inp[slot][t]);
      this.next[slot] = t + 1;
      this.send({ t: 'in', s: slot, f, b, a: adv });
    }
    const ev = this.simulate(T);
    this.confirm();
    return late.length ? [...late, ...ev] : ev;
  }
  /** non-noisy events that re-simulation produced and the first run had not (see applyRollback) */
  private late: Ev[] = [];

  /** true when the remote side runs well ahead of us (say after this tab was hidden): run an extra frame */
  catchUp(): boolean {
    return this.s.winner < 0 && (this.remoteAdv - this.advantage()) / 2 >= 2;
  }

  /** frames we are ahead of the slowest remote human, as far as we can see */
  private advantage(): number {
    let r = Infinity;
    for (let i = 0; i < this.newest.length; i++)
      if (!this.isLocal[i] && this.handovers.humanAt(i, this.s.tick + 1))
        r = Math.min(r, this.newest[i] - this.delay);
    return r === Infinity ? 0 : this.s.tick - r;
  }

  private put(slot: number, t: number, b: number) {
    this.inp[slot][t] = (b | 0) & ALL_BITS; // the relay keeps only these bits, so the sender must too
    if (t > this.newest[slot]) this.newest[slot] = t;
  }

  private predict(slot: number, t: number): number {
    const real = this.inp[slot][t];
    if (real !== undefined) return real;
    return this.inp[slot][Math.min(this.known[slot], t)] ?? 0; // repeat the last input we know
  }

  private simulate(t: number): Ev[] {
    const { s, w } = this;
    for (const h of this.handovers.at(t))
      this.bots[h.slot] = h.human
        ? null
        : freshBot(h.slot, this.header.slots[h.slot], this.header.seed, h.tick);
    const masks = this.header.slots.map((_, i) =>
      this.handovers.humanAt(i, t) ? this.predict(i, t) : this.bots[i]!.act(s, w),
    );
    for (let i = 0; i < masks.length; i++) this.used[i][t] = masks[i];
    const ev = step(s, masks, w);
    this.evs.set(t, ev);
    this.snaps.set(t, this.snap());
    this.simAt[t] ??= this.frames;
    // keys were inserted in tick order (re-setting one keeps its place), so the oldest come first
    const keep = Math.min(this.logged, t - this.maxRollback - 2);
    for (const k of this.snaps.keys()) {
      if (k >= keep) break;
      this.snaps.delete(k);
      this.evs.delete(k);
    }
    return ev;
  }

  private snap(): Snap {
    return { s: cloneState(this.s), bots: this.bots.map((b) => b?.save() ?? null) };
  }

  private restore(t: number): boolean {
    const sn = this.snaps.get(t);
    if (!sn) return false;
    const c = cloneState(sn.s);
    for (const k of Object.keys(c) as (keyof State)[])
      (this.s as unknown as Record<string, unknown>)[k] = c[k];
    // a slot may have changed hands since this snapshot: rebuild its bot if it had one then
    sn.bots.forEach((m, i) => {
      if (!m) return;
      this.bots[i] ??= freshBot(i, this.header.slots[i], this.header.seed, 0);
      this.bots[i]!.load(m);
    });
    return true;
  }

  private applyRollback() {
    if (this.rollTo === Infinity) return;
    const from = this.rollTo,
      frontier = this.s.tick;
    this.rollTo = Infinity;
    if (from > frontier) return;
    // never throw out of tick(): a rollback past the snapshots kept is a desync, and the match plays on as it stands
    if (!this.snaps.has(from - 1)) {
      this.flagDesync(
        from,
        `rollback to tick ${from - 1} but no snapshot (frontier ${frontier}, confirmed ${this.logged})`,
      );
      return;
    }
    // what the predicted run already showed, as a multiset of event signatures (ticks may shift a frame, so not by tick)
    // who and what only: a re-run may move a takedown a pixel or a tick, and that is the same takedown
    const sig = (e: Ev) =>
      `${e.e}|${e.slot ?? ''}|${e.victim ?? ''}|${e.by ?? ''}|${e.stone ?? ''}|${e.kiln ?? ''}|${e.team ?? ''}`;
    const seen = new Map<string, number>();
    for (let t = from; t <= frontier; t++)
      for (const e of this.evs.get(t) ?? []) if (!e.noisy) seen.set(sig(e), (seen.get(sig(e)) ?? 0) + 1);
    this.restore(from - 1);
    for (let t = from; t <= frontier; t++) {
      for (const e of this.simulate(t)) {
        if (e.noisy) continue;
        const k = sig(e),
          n = seen.get(k) ?? 0;
        if (n > 0) seen.set(k, n - 1);
        else this.late.push(e);
      }
    }
    this.stats.rollbacks++;
    this.stats.maxDepth = Math.max(this.stats.maxDepth, frontier - from + 1);
  }

  /**
   * Does a remote human's input gate tick `t`? Then the relay cannot schedule a handover at or before it once that input
   * is here (it picks a tick HANDOVER_MARGIN past every input it holds, and sends the handover before later inputs).
   */
  private gated(t: number): boolean {
    for (let i = 0; i < this.isLocal.length; i++)
      if (!this.isLocal[i] && this.handovers.humanAt(i, t)) return true;
    return false;
  }

  /** append every newly confirmed tick to the log, exactly as Match does for a local game */
  private confirm() {
    const c = Math.min(this.confirmed(), this.s.tick);
    for (let t = this.logged + 1; t <= c && !this.ended; t++) {
      if (!this.gated(t) && this.frames - this.simAt[t] < this.margin) break; // a handover for this tick may still be on its way
      // who took over is not logged: a typed name is personal data (AGENTS.md §6); the slot's header entry carries its pseudonymous id
      for (const h of this.handovers.at(t))
        this.log.push({ t: 'marker', tick: t, slot: h.slot, kind: h.human ? 'takeover' : 'release' });
      for (let i = 0; i < this.used.length; i++) {
        const b = this.used[i][t];
        if (b !== this.lastMask[i]) {
          this.log.push({ t: 'input', tick: t, slot: i, b });
          this.lastMask[i] = b;
        }
      }
      for (const e of this.evs.get(t) ?? []) {
        if (e.noisy) continue;
        if (e.e === 'report') this.log.push({ t: 'marker', tick: t, slot: e.slot as number, kind: 'report' });
        else this.log.push({ t: 'ev', ...e });
      }
      const st = this.snaps.get(t)!.s;
      if (t % this.hashEvery === 0) {
        const h = hashState(st);
        this.log.push({ t: 'hash', tick: t, h });
        this.onHash(t, h);
      }
      if (st.winner >= 0) {
        this.log.push({ t: 'end', tick: t, winner: TEAM[st.winner], by: st.winBy, hash: hashState(st) });
        this.ended = true;
      }
      this.logged = t;
      if (t % NET_EVERY === 0) {
        const n = this.stats;
        this.net.push({
          t: 'net',
          tick: t,
          frontier: this.s.tick,
          rollbacks: n.rollbacks,
          maxDepth: n.maxDepth,
          stalls: n.stalls,
          slowed: n.slowed,
          advantage: n.advantage,
        });
      }
    }
    this.stats.confirmed = this.logged;
  }

  /** `tick`: when the marker is the relay's (a report), the tick it stamped, so every screen logs the same line */
  mark(slot: number, kind: string, note?: string, tick = this.s.tick) {
    this.log.push({ t: 'marker', tick, slot, kind, note });
  }
  /** the match log; `net: true` adds this screen's `net` diagnostics lines (which differ from screen to screen) */
  ndjson(opts: { net?: boolean } = {}): string {
    return [...this.log, ...(opts.net ? this.net : [])].map((l) => JSON.stringify(l)).join('\n') + '\n';
  }
}
