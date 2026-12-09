// Match = world + state + one input source per slot + an event-sourced log.
// The same class runs headless (CLI, tests, tournaments) and in the browser client.
import { APP_VERSION, GIT_COMMIT } from '../version';
import { World, makeWorld, worldFor, cleanOverrides, DEFAULT_MAP, type TuneOverrides } from '../sim/world';
import { State, Ev, SlotCfg, Team, createState, step, hashState, SIM_VERSION, TEAM } from '../sim/sim';
import { ALL_BITS } from '../sim/bits';
import { Bot, Tier, pickBots } from '../ai/bot';
import { Handovers, freshBot } from './handover';

export interface SlotSpec extends SlotCfg {
  kind: 'human' | 'bot';
  bot?: string;
  tier?: Tier;
  device?: string;
  /** pseudonymous player id (AGENTS.md §4): never a name. Header only: createState reads team and role, so it is in no state or hash */
  pid?: string;
}
export interface Header {
  t: 'header';
  v: 1;
  game: 'lanternfall';
  sim: string;
  tuning: string;
  tuningHash: string;
  map: string;
  seed: number;
  slots: SlotSpec[];
  hashEvery: number;
  /** rules changed for this match (Advanced rules): overrides of data/tuning.json by key; `tuningHash` covers them */
  tune?: TuneOverrides;
  platform?: string;
  created?: string;
  /** the app build that recorded it: package version and git commit (src/version.ts) */
  app?: string;
  commit?: string;
}
export type LogLine =
  | Header
  | { t: 'input'; tick: number; slot: number; b: number }
  | { t: 'ev'; tick: number; [k: string]: unknown }
  | { t: 'hash'; tick: number; h: string }
  | { t: 'net'; tick: number; [k: string]: unknown }
  | { t: 'marker'; tick: number; slot: number; kind: string; note?: string }
  | { t: 'end'; tick: number; winner: string; by: string; hash: string };

const HASH_EVERY = 60;

/** Build a standard line-up: `size` players per team (1 Matriarch + size-1 Glimmers), humans placed by request, bots fill. */
export function lineup(
  seed: number,
  size: number,
  humans: { team: Team; role: 'matriarch' | 'glimmer'; device?: string }[] = [],
  tiers: [Tier, Tier] = ['silver', 'silver'],
): SlotSpec[] {
  const slots: SlotSpec[] = [];
  for (const team of [0, 1] as Team[]) {
    const picks = pickBots(seed, team, size - 1);
    const mine = humans.filter((h) => h.team === team);
    const hm = mine.find((h) => h.role === 'matriarch');
    slots.push(
      hm
        ? { team, role: 'matriarch', kind: 'human', device: hm.device }
        : { team, role: 'matriarch', kind: 'bot', bot: picks.matriarch, tier: tiers[team] },
    );
    const hg = mine.filter((h) => h.role === 'glimmer');
    for (let i = 0; i < size - 1; i++) {
      const h = hg[i];
      slots.push(
        h
          ? { team, role: 'glimmer', kind: 'human', device: h.device }
          : { team, role: 'glimmer', kind: 'bot', bot: picks.glimmers[i], tier: tiers[team] },
      );
    }
  }
  return slots;
}

export class Match {
  readonly w: World;
  readonly s: State;
  readonly bots: (Bot | null)[];
  readonly log: LogLine[] = [];
  readonly inputs: number[];
  private last: number[];
  /** slots changing hands mid-match: applied at their tick, recorded as markers */
  readonly handovers: Handovers;
  constructor(
    readonly header: Header,
    w?: World,
  ) {
    this.w = w ?? worldFor(header.map, header.tune);
    this.s = createState(this.w, header.slots, header.seed);
    this.bots = header.slots.map((sl, i) =>
      sl.kind === 'bot' ? new Bot(i, sl.bot ?? 'opportunist', sl.tier ?? 'silver', header.seed) : null,
    );
    this.inputs = header.slots.map(() => 0);
    this.last = header.slots.map(() => -1);
    this.handovers = new Handovers(header.slots.map((sl) => sl.kind === 'human'));
    this.log.push(header);
  }
  static create(
    seed: number,
    slots: SlotSpec[],
    platform = 'node',
    map = DEFAULT_MAP,
    tune: TuneOverrides = {},
  ): Match {
    const w = worldFor(map, tune);
    const overrides = cleanOverrides(tune);
    return new Match(
      {
        t: 'header',
        v: 1,
        game: 'lanternfall',
        sim: SIM_VERSION,
        tuning: w.tuningVersion,
        tuningHash: w.tuningHash,
        map: w.map.id,
        seed,
        slots,
        hashEvery: HASH_EVERY,
        ...(Object.keys(overrides).length > 0 ? { tune: overrides } : {}),
        platform,
        app: APP_VERSION,
        commit: GIT_COMMIT,
      },
      w,
    );
  }

  /** Advance one tick. `human` supplies masks for human slots. Returns events. */
  tick(human: (slot: number) => number = () => 0): Ev[] {
    const { s, w } = this;
    if (s.winner >= 0) return [];
    for (const h of this.handovers.at(s.tick + 1)) {
      this.bots[h.slot] = h.human
        ? null
        : freshBot(h.slot, this.header.slots[h.slot], this.header.seed, h.tick);
      this.log.push({ t: 'marker', tick: h.tick, slot: h.slot, kind: h.human ? 'takeover' : 'release' }); // no note: a player's name never goes in a log
    }
    for (let i = 0; i < this.inputs.length; i++) {
      const b = this.bots[i];
      this.inputs[i] = b ? b.act(s, w) : (human(i) | 0) & ALL_BITS;
    }
    const tick = s.tick + 1;
    for (let i = 0; i < this.inputs.length; i++) {
      if (this.inputs[i] !== this.last[i]) {
        this.log.push({ t: 'input', tick, slot: i, b: this.inputs[i] });
        this.last[i] = this.inputs[i];
      }
    }
    const ev = step(s, this.inputs, w);
    for (const e of ev) {
      if (e.noisy) continue;
      if (e.e === 'report') this.log.push({ t: 'marker', tick, slot: e.slot as number, kind: 'report' });
      else this.log.push({ t: 'ev', ...e });
    }
    if (tick % (this.header.hashEvery > 0 ? this.header.hashEvery : HASH_EVERY) === 0)
      this.log.push({ t: 'hash', tick, h: hashState(s) });
    if (s.winner >= 0)
      this.log.push({ t: 'end', tick, winner: TEAM[s.winner], by: s.winBy, hash: hashState(s) });
    return ev;
  }

  /**
   * Hand `slot` to a human (or back to its bot) from tick `at` on. Replays stay exact because every slot's input is
   * logged, bot or not; a marker records the change.
   */
  schedule(slot: number, human: boolean, at: number, note?: string) {
    if (at <= this.s.tick) throw new Error(`handover at ${at} but the match is already at ${this.s.tick}`);
    this.handovers.add({ tick: at, slot, human, note });
  }

  mark(slot: number, kind: string, note?: string) {
    this.log.push({ t: 'marker', tick: this.s.tick, slot, kind, note });
  }
  ndjson(): string {
    return this.log.map((l) => JSON.stringify(l)).join('\n') + '\n';
  }
}

export function runHeadless(
  seed: number,
  size = 5,
  maxTicks = 60 * 60 * 8,
  tiers: [Tier, Tier] = ['silver', 'silver'],
  map = DEFAULT_MAP,
): Match {
  const m = Match.create(seed, lineup(seed, size, [], tiers), 'node', map);
  while (m.s.winner < 0 && m.s.tick < maxTicks) m.tick();
  return m;
}

/** this build's sim version and tuning hash: a relay and the screens must share it, or the relay's own sim never sees the same win (and a rematch waits forever) */
let build = '';
export const simBuild = () => (build ||= `${SIM_VERSION}/${makeWorld(DEFAULT_MAP).tuningHash}`);
