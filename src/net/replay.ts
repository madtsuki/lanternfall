// Rebuild any match from its log: header + input deltas are the source of truth (AGENTS.md §4).
import { World, worldFor } from '../sim/world';
import { State, createState, step, hashState, cloneState, Ev, SIM_VERSION } from '../sim/sim';
import type { Header, LogLine } from './match';

export interface Parsed {
  header: Header;
  inputs: Map<number, { slot: number; b: number }[]>;
  hashes: Map<number, string>;
  end?: { tick: number; hash: string };
  markers: LogLine[];
  lastTick: number;
}

export function parseLog(text: string): Parsed {
  const lines = text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as LogLine);
  const header = lines.find((l) => l.t === 'header') as Header;
  if (!header) throw new Error('log has no header');
  const inputs = new Map<number, { slot: number; b: number }[]>();
  const hashes = new Map<number, string>();
  const markers: LogLine[] = [];
  let end: Parsed['end'];
  let lastTick = 0;
  for (const l of lines) {
    if ('tick' in l) lastTick = Math.max(lastTick, l.tick);
    if (l.t === 'input') {
      const a = inputs.get(l.tick) ?? [];
      a.push({ slot: l.slot, b: l.b });
      inputs.set(l.tick, a);
    } else if (l.t === 'hash') hashes.set(l.tick, l.h);
    else if (l.t === 'end') end = { tick: l.tick, hash: l.hash };
    else if (l.t === 'marker') markers.push(l);
    // 'ev' and 'net' lines are derived or diagnostic: a replay ignores them
  }
  return { header, inputs, hashes, end, markers, lastTick };
}

export class Replayer {
  readonly w: World;
  s: State;
  private masks: number[];
  private snaps = new Map<number, { s: State; masks: number[] }>();
  constructor(readonly log: Parsed) {
    this.w = worldFor(log.header.map, log.header.tune);
    this.s = createState(this.w, log.header.slots, log.header.seed);
    this.masks = log.header.slots.map(() => 0);
    this.snaps.set(0, { s: cloneState(this.s), masks: [...this.masks] });
  }
  stepOnce(): Ev[] {
    const tick = this.s.tick + 1;
    for (const i of this.log.inputs.get(tick) ?? []) this.masks[i.slot] = i.b;
    const ev = step(this.s, this.masks, this.w);
    if (tick % 600 === 0) this.snaps.set(tick, { s: cloneState(this.s), masks: [...this.masks] });
    return ev;
  }
  /** jump to tick using the nearest snapshot at or before it */
  seek(tick: number) {
    let best = 0;
    for (const k of this.snaps.keys()) if (k <= tick && k > best) best = k;
    if (this.s.tick > tick || best > this.s.tick) {
      const sn = this.snaps.get(best)!;
      this.s = cloneState(sn.s);
      this.masks = [...sn.masks];
    }
    while (this.s.tick < tick && this.s.winner < 0) this.stepOnce();
  }
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  mismatchAt: number | null;
  finalTick: number;
  /**
   * why it failed (absent when ok): 'header' no (readable) header; 'version' recorded by another sim version or tuning
   * (replay it at that version); 'hash' a recorded hash differs; 'trailing' the log has hashes (or its end) past the
   * tick the replay ended on; 'unchecked' it holds no hash to check, so nothing was verified
   */
  reason?: 'header' | 'version' | 'hash' | 'trailing' | 'unchecked';
  /** with reason 'version': what the log was recorded with, and what this build is */
  recorded?: { sim: string; tuningHash: string };
  build?: { sim: string; tuningHash: string };
}

/**
 * Verify every recorded hash. `mismatchAt` is the first tick that fails (a differing hash, or a recorded hash the replay
 * never reaches). `anyVersion` replays a log from another sim version or tuning anyway (its hashes will then differ).
 */
export function verify(text: string, opts: { anyVersion?: boolean } = {}): VerifyResult {
  let log: Parsed, r: Replayer;
  try {
    log = parseLog(text);
    r = new Replayer(log);
  } catch {
    return { ok: false, checked: 0, mismatchAt: null, finalTick: 0, reason: 'header' };
  }
  const recorded = { sim: log.header.sim, tuningHash: log.header.tuningHash },
    build = { sim: SIM_VERSION, tuningHash: r.w.tuningHash };
  if (!opts.anyVersion && (recorded.sim !== build.sim || recorded.tuningHash !== build.tuningHash))
    return { ok: false, checked: 0, mismatchAt: null, finalTick: 0, reason: 'version', recorded, build };
  let checked = 0;
  const target = log.end?.tick ?? log.lastTick;
  while (r.s.tick < target && r.s.winner < 0) {
    r.stepOnce();
    const h = log.hashes.get(r.s.tick);
    if (h) {
      checked++;
      if (h !== hashState(r.s))
        return { ok: false, checked, mismatchAt: r.s.tick, finalTick: r.s.tick, reason: 'hash' };
    }
  }
  const finalTick = r.s.tick;
  // the replay ended (a win) before the log did: whatever the log says happened after that never did
  let beyond = log.end && log.end.tick !== finalTick ? log.end.tick : Infinity;
  for (const t of log.hashes.keys()) if (t > finalTick && t < beyond) beyond = t;
  if (beyond !== Infinity) return { ok: false, checked, mismatchAt: beyond, finalTick, reason: 'trailing' };
  if (log.end) {
    checked++;
    if (log.end.hash !== hashState(r.s))
      return { ok: false, checked, mismatchAt: finalTick, finalTick, reason: 'hash' };
  }
  if (checked === 0) return { ok: false, checked, mismatchAt: null, finalTick, reason: 'unchecked' };
  return { ok: true, checked, mismatchAt: null, finalTick };
}
