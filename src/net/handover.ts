// Slots changing hands mid-match (a phone takes over a bot, a player leaves and a bot takes over again).
// Every peer and the relay apply a handover at the same tick, so the match stays deterministic: the relay picks
// that tick far enough ahead that nobody has simulated it yet (docs/GDD.md §12).
import { Bot } from '../ai/bot';
import type { SlotSpec } from './match';

export interface Handover {
  tick: number;
  slot: number;
  human: boolean;
  note?: string;
}

export class Handovers {
  private list: Handover[] = [];
  constructor(private readonly base: boolean[]) {}

  add(h: Handover) {
    this.list.push(h);
    this.list.sort((a, b) => a.tick - b.tick); // stable: equal ticks keep the order they were scheduled in
  }
  /** is `slot` played by a human at tick `t`? */
  humanAt(slot: number, t: number): boolean {
    let h = this.base[slot];
    for (const x of this.list) {
      if (x.tick > t) break;
      if (x.slot === slot) h = x.human;
    }
    return h;
  }
  /** first tick >= `from` at which `slot` is human, or Infinity */
  nextHuman(slot: number, from: number): number {
    if (this.humanAt(slot, from)) return from;
    for (const x of this.list)
      if (x.slot === slot && x.tick >= from && x.human && this.humanAt(slot, x.tick)) return x.tick;
    return Infinity;
  }
  at(t: number): Handover[] {
    return this.list.filter((x) => x.tick === t);
  }
  get all(): readonly Handover[] {
    return this.list;
  }
}

/** the bot that takes a slot back: seeded by the handover tick, so every peer builds the same one */
export function freshBot(slot: number, spec: SlotSpec, seed: number, tick: number): Bot {
  return new Bot(slot, spec.bot ?? 'opportunist', spec.tier ?? 'silver', (seed + tick) >>> 0);
}
