// tune sweep (AGENTS.md §5, §7): bot matches under tuning overrides, scored against
// data/balance-targets.json.
//   npx tsx tools/tune-sweep.ts [--set "pod.regrowTicks=900,hearth.socketsBase=12"] [--games 8]
//                               [--maps all|a,b] [--size 4] [--seed 300] [--lineup default|human]
// Each --set is one config (repeat --set to compare several; no --set = current tuning). Prints, per config:
// win-condition shares, median match length, comeback rate at 120 s, first-blood -> win correlation, and
// which targets miss. It proposes nothing on its own: a human picks the config and edits data/tuning.json.
// `npm run cli -- tune sweep` and the MCP tool tune_sweep call runSweep() directly.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { median, quantile } from 'simple-statistics';
import tuningJson from '../data/tuning.json';
import targets from '../data/balance-targets.json';
import { Match, lineup, type SlotSpec } from '../src/net/match';
import { makeWorld, MAPS, type TuningJson, type World } from '../src/sim/world';
import { progress, SIM_VERSION } from '../src/sim/sim';

const MAX_TICKS = 60 * 60 * 10;
/** the tick at which the leader is noted, for the comeback rate (120 s) */
const LEADER_TICK = 120 * 60;
/** a team leads when its best race is this far ahead of the other team's */
const LEAD_MARGIN = 0.05;

export type LineupKind = 'default' | 'human';

/**
 * Glimmer personalities for the human-like line-up: mostly fighters, with one of each race's specialist in the
 * rotation. People arm up and hunt far more than a team of forager + shepherd + stargazer does.
 */
const HUMAN_LIKE_GLIMMERS = [
  'harrier',
  'gambler',
  'opportunist',
  'novice',
  'usurper',
  'forager',
  'shepherd',
  'stargazer',
];

/** "default", "human" or nothing (default). */
export function parseLineup(value: string | undefined): LineupKind {
  if (value === undefined || value === 'default') {
    return 'default';
  }
  if (value !== 'human') {
    throw new Error(`--lineup takes default or human, not ${value}`);
  }
  return 'human';
}

/**
 * A line-up that plays more like a room of people than each seed's usual bots do: gold Matriarchs (people
 * duel and land dives) and Glimmers drawn from HUMAN_LIKE_GLIMMERS, rotating with the game and the team. With the
 * usual line-up every team has a forager, a shepherd and a stargazer, and the four races end about evenly; with
 * this one snuff ended 80% of matches under tuning 0.16.0, which is what playtests with people showed
 * (docs/GDD.md §7).
 */
export function humanLikeLineup(seed: number, game: number, size: number): SlotSpec[] {
  const placed = [0, 0];
  return lineup(seed, size).map((slot) => {
    if (slot.role === 'matriarch') {
      return { ...slot, tier: 'gold' };
    }
    const pick = game * (size - 1) + slot.team * 2 + placed[slot.team];
    placed[slot.team]++;
    return { ...slot, bot: HUMAN_LIKE_GLIMMERS[pick % HUMAN_LIKE_GLIMMERS.length] };
  });
}

export interface SweepOptions {
  /** one tuning override spec per config, e.g. "pod.regrowTicks=900"; "" is the current tuning */
  sets: string[];
  games: number;
  size: number;
  seed: number;
  maps: string[];
  /** which bots play: each seed's usual line-up, or the human-like one */
  lineup?: LineupKind;
}

export interface TargetMiss {
  /** a win condition, "median", "comeback" or "first blood" */
  target: string;
  /** the measured value, as printed */
  value: string;
}

export interface SweepResult {
  spec: string;
  matches: number;
  winShare: Record<string, number>;
  seconds: { median: number; p25: number; p75: number };
  comeback: { rate: number; sample: number };
  firstBloodWinRate: number;
  perMap: Record<string, Record<string, number>>;
  misses: TargetMiss[];
}

/** A copy of `base` with "a.b=1,c=2" overrides applied; throws on a key the tuning does not have. */
export function applyTuning(base: TuningJson, spec: string): TuningJson {
  // tuning.json is one or two levels of named numbers; the overrides address it by key, so it is edited as a
  // plain record and handed back as the type it came in as
  const tuning = structuredClone(base) as unknown as Record<string, number | Record<string, number>>;
  const overrides = spec
    .split(',')
    .map((override) => override.trim())
    .filter(Boolean);
  for (const override of overrides) {
    const [keyPath, value] = override.split('=');
    const [group, field] = keyPath.split('.');
    const groupValue = tuning[group];
    if (groupValue === undefined) {
      throw new Error(`unknown tuning key ${keyPath}`);
    }
    if (!field) {
      tuning[group] = Number(value);
    } else if (typeof groupValue === 'object' && field in groupValue) {
      groupValue[field] = Number(value);
    } else {
      throw new Error(`unknown tuning key ${keyPath}`);
    }
  }
  return tuning as unknown as TuningJson;
}

interface MatchOutcome {
  /** win condition, or "timeout" */
  wonBy: string;
  winner: number;
  seconds: number;
  /** the team ahead at 120 s, or -1 */
  leaderAt120s: number;
  /** the team that made the first kill, or -1 */
  firstBloodTeam: number;
}

function playMatch(
  world: World,
  tuning: TuningJson,
  map: string,
  seed: number,
  slots: SlotSpec[],
): MatchOutcome {
  const match = new Match(
    {
      t: 'header',
      v: 1,
      game: 'lanternfall',
      sim: SIM_VERSION,
      tuning: tuning.version,
      tuningHash: world.tuningHash,
      map,
      seed,
      slots,
      hashEvery: 60,
    },
    world,
  );
  let leaderAt120s = -1;
  let firstBloodTeam = -1;
  while (match.s.winner < 0 && match.s.tick < MAX_TICKS) {
    for (const event of match.tick()) {
      const killer = event.by;
      if (event.e === 'kill' && firstBloodTeam < 0 && typeof killer === 'number' && killer >= 0) {
        firstBloodTeam = match.s.players[killer].team;
      }
    }
    if (match.s.tick === LEADER_TICK) {
      // leader = the team furthest along its best win condition
      const [dusk, dawn] = progress(match.s, world).map((races) =>
        Math.max(races.snuff, races.harvest, races.procession, races.constellation),
      );
      if (dusk > dawn + LEAD_MARGIN) {
        leaderAt120s = 0;
      } else if (dawn > dusk + LEAD_MARGIN) {
        leaderAt120s = 1;
      }
    }
  }
  return {
    wonBy: match.s.winner < 0 ? 'timeout' : match.s.winBy,
    winner: match.s.winner,
    seconds: match.s.tick / 60,
    leaderAt120s,
    firstBloodTeam,
  };
}

const percent = (share: number) => `${(100 * share).toFixed(0)}%`;

function missedTargets(result: Omit<SweepResult, 'misses'>): TargetMiss[] {
  const misses: TargetMiss[] = [];
  for (const [winBy, [low, high]] of Object.entries(targets.winShare)) {
    const share = result.winShare[winBy];
    if (share < low || share > high) {
      misses.push({ target: winBy, value: percent(share) });
    }
  }
  const [shortest, longest] = targets.medianMatchSeconds;
  if (result.seconds.median < shortest || result.seconds.median > longest) {
    misses.push({ target: 'median', value: `${result.seconds.median.toFixed(0)}s` });
  }
  if (result.comeback.rate < targets.comebackRateAt120s.min) {
    misses.push({ target: 'comeback', value: percent(result.comeback.rate) });
  }
  if (result.firstBloodWinRate > targets.firstBloodWinCorrelation.max) {
    misses.push({ target: 'first blood', value: percent(result.firstBloodWinRate) });
  }
  return misses;
}

function sweepOne(spec: string, options: SweepOptions): SweepResult {
  const tuning = applyTuning(tuningJson, spec);
  const wins: Record<string, number> = { snuff: 0, harvest: 0, procession: 0, constellation: 0, timeout: 0 };
  const perMap: Record<string, Record<string, number>> = {};
  const lengths: number[] = [];
  const comeback = { decided: 0, turned: 0 };
  const firstBlood = { decided: 0, won: 0 };

  for (const map of options.maps) {
    const world = makeWorld(map, tuning);
    perMap[map] = {};
    for (let game = 0; game < options.games; game++) {
      const seed = options.seed + game;
      const slots =
        options.lineup === 'human' ? humanLikeLineup(seed, game, options.size) : lineup(seed, options.size);
      const outcome = playMatch(world, tuning, map, seed, slots);
      wins[outcome.wonBy]++;
      perMap[map][outcome.wonBy] = (perMap[map][outcome.wonBy] ?? 0) + 1;
      lengths.push(outcome.seconds);
      if (outcome.winner < 0) {
        continue;
      }
      if (outcome.leaderAt120s >= 0) {
        comeback.decided++;
        comeback.turned += outcome.winner !== outcome.leaderAt120s ? 1 : 0;
      }
      if (outcome.firstBloodTeam >= 0) {
        firstBlood.decided++;
        firstBlood.won += outcome.winner === outcome.firstBloodTeam ? 1 : 0;
      }
    }
  }

  const matches = lengths.length;
  const result = {
    spec,
    matches,
    winShare: Object.fromEntries(Object.entries(wins).map(([winBy, count]) => [winBy, count / matches])),
    seconds: { median: median(lengths), p25: quantile(lengths, 0.25), p75: quantile(lengths, 0.75) },
    comeback: { rate: comeback.turned / Math.max(1, comeback.decided), sample: comeback.decided },
    firstBloodWinRate: firstBlood.won / Math.max(1, firstBlood.decided),
    perMap,
  };
  return { ...result, misses: missedTargets(result) };
}

/** Play `games` bot matches per map under each config and score them against the balance targets. */
export function runSweep(options: SweepOptions): SweepResult[] {
  if (options.games < 1 || options.maps.length === 0) {
    throw new Error('a sweep needs at least one game on at least one map');
  }
  const specs = options.sets.length > 0 ? options.sets : [''];
  return specs.map((spec) => sweepOne(spec, options));
}

/** The report for one config, as the script prints it. */
export function formatSweep(result: SweepResult, options: SweepOptions): string {
  const shares = Object.entries(result.winShare).map(([winBy, share]) => `${winBy} ${percent(share)}`);
  const maps = Object.entries(result.perMap).map(([map, wins]) => {
    const counts = Object.entries(wins).map(([winBy, count]) => `${winBy[0]}${count}`);
    return `${map}: ${counts.join(' ')}`;
  });
  const { median: medianSeconds, p25, p75 } = result.seconds;
  const misses = result.misses.map((miss) => `${miss.target} ${miss.value}`);
  const size = `${options.size}v${options.size}`;
  return [
    '',
    `[${result.spec || 'current tuning'}]  ${result.matches} matches ` +
      `(${options.maps.length} maps x ${options.games}, ${size}${options.lineup === 'human' ? ', human-like line-up' : ''})`,
    `  wins  ${shares.join('  ')}`,
    `  median ${medianSeconds.toFixed(0)} s (p25 ${p25.toFixed(0)}, p75 ${p75.toFixed(0)})  ` +
      `comeback@120s ${percent(result.comeback.rate)} (n ${result.comeback.sample})  ` +
      `first-blood wins ${percent(result.firstBloodWinRate)}`,
    `  per map  ${maps.join(' | ')}`,
    `  ${misses.length > 0 ? `MISSES ${misses.join(', ')}` : 'all targets met'}`,
  ].join('\n');
}

function main(): void {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', multiple: true, default: [] },
      games: { type: 'string', default: '8' },
      maps: { type: 'string', default: 'all' },
      size: { type: 'string', default: '4' },
      seed: { type: 'string', default: '300' },
      lineup: { type: 'string', default: 'default' },
    },
  });
  const options: SweepOptions = {
    sets: values.set,
    games: Number(values.games),
    size: Number(values.size),
    seed: Number(values.seed),
    maps: values.maps === 'all' ? Object.keys(MAPS) : values.maps.split(','),
    lineup: parseLineup(values.lineup),
  };
  for (const result of runSweep(options)) {
    console.log(formatSweep(result, options));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
