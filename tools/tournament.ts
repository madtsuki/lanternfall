// `bots tournament` and `tune sweep` (AGENTS.md §5, §7) for the CLI and the MCP server: bot matches at full
// speed, with the stats the nightly run reports.
import { median } from 'simple-statistics';
import targets from '../data/balance-targets.json';
import { Match, lineup, type SlotSpec } from '../src/net/match';
import { TEAM } from '../src/sim/sim';
import { DEFAULT_MAP, MAPS } from '../src/sim/world';
import type { Tier } from '../src/ai/bot';
import { BOT_ROLES, ROSTER } from './session';
import { formatSweep, humanLikeLineup, runSweep, type LineupKind, type SweepOptions } from './tune-sweep';

export interface TournamentOptions {
  /** matches per map */
  games?: number;
  size?: number;
  seed?: number;
  tiers?: [Tier, Tier];
  maps?: string[];
  /** personality ids to draw line-ups from; without it each seed's usual line-up plays */
  roster?: string[];
  /** "human": the human-like line-up (tools/tune-sweep.ts) in place of each seed's usual one; a roster wins */
  lineup?: LineupKind;
  maxTicks?: number;
  /** called with one line per finished match */
  onGame?: (line: string) => void;
}

/** Ticks as m:ss. */
function clock(ticks: number): string {
  const seconds = Math.floor(ticks / 60);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * "all" = every personality that plays; otherwise a list of ids; nothing or "default" = the usual line-ups.
 */
export function parseRoster(value: string | undefined): string[] | undefined {
  if (!value || value === 'default') {
    return undefined;
  }
  const ids = value === 'all' ? ROSTER : value.split(',');
  for (const id of ids) {
    if (!BOT_ROLES[id]) {
      throw new Error(`unknown bot ${id}; one of ${Object.keys(BOT_ROLES).join(', ')}`);
    }
  }
  return ids;
}

/**
 * A line-up drawn from `roster`: each role takes the personalities allowed in it, rotating with the game and
 * the team so every personality gets to play on both sides.
 */
function rosterLineup(
  seed: number,
  game: number,
  size: number,
  tiers: [Tier, Tier],
  roster: string[],
): SlotSpec[] {
  const matriarchs = roster.filter((id) => BOT_ROLES[id].includes('matriarch'));
  const glimmers = roster.filter((id) => BOT_ROLES[id].includes('glimmer'));
  const glimmersPlaced = [0, 0];
  return lineup(seed, size, [], tiers).map((slot) => {
    const pool = slot.role === 'matriarch' ? matriarchs : glimmers;
    if (pool.length === 0) {
      // nobody on the roster plays this role: keep the seed's usual pick
      return slot;
    }
    let pick = game + slot.team;
    if (slot.role === 'glimmer') {
      const teamOffset = slot.team * Math.ceil(pool.length / 2);
      pick = game * (size - 1) + teamOffset + glimmersPlaced[slot.team];
      glimmersPlaced[slot.team]++;
    }
    return { ...slot, bot: pool[pick % pool.length] };
  });
}

/**
 * The balance targets a plain tournament can judge (tools/tune-sweep.ts adds comeback rate and first blood).
 */
function missedTargets(winsBy: Record<string, number>, matches: number, medianTicks: number): string[] {
  const misses: string[] = [];
  for (const [winBy, [low, high]] of Object.entries(targets.winShare)) {
    const share = (winsBy[winBy] ?? 0) / matches;
    if (share < low || share > high) {
      misses.push(`${winBy} ${Math.round(share * 100)}% (target ${low * 100}-${high * 100}%)`);
    }
  }
  const [shortest, longest] = targets.medianMatchSeconds;
  const medianSeconds = medianTicks / 60;
  if (medianSeconds < shortest || medianSeconds > longest) {
    misses.push(`median ${Math.round(medianSeconds)} s (target ${shortest}-${longest} s)`);
  }
  return misses;
}

/** `games` bot matches per map at full speed. Without a roster the line-ups are each seed's usual picks. */
export function tournament(options: TournamentOptions = {}) {
  const games = options.games ?? 40;
  const size = options.size ?? 5;
  const firstSeed = options.seed ?? 1;
  const tiers = options.tiers ?? ['silver', 'silver'];
  const maps = options.maps ?? [DEFAULT_MAP];
  const maxTicks = options.maxTicks ?? 60 * 60 * 10;

  const winsBy: Record<string, number> = {};
  const teamWins = [0, 0];
  const lengths: number[] = [];
  const perMap: Record<string, Record<string, number>> = {};
  const botRecords: Record<string, { played: number; won: number }> = {};
  const startedAt = Date.now();

  for (const map of maps) {
    perMap[map] = {};
    for (let game = 0; game < games; game++) {
      const seed = firstSeed + game;
      let slots = lineup(seed, size, [], tiers);
      if (options.roster) {
        slots = rosterLineup(seed, game, size, tiers, options.roster);
      } else if (options.lineup === 'human') {
        slots = humanLikeLineup(seed, game, size);
      }
      const match = Match.create(seed, slots, 'node', map);
      while (match.s.winner < 0 && match.s.tick < maxTicks) {
        match.tick();
      }
      const state = match.s;
      const wonBy = state.winner >= 0 ? state.winBy : 'timeout';
      winsBy[wonBy] = (winsBy[wonBy] ?? 0) + 1;
      perMap[map][wonBy] = (perMap[map][wonBy] ?? 0) + 1;
      if (state.winner >= 0) {
        teamWins[state.winner]++;
      }
      lengths.push(state.tick);
      for (const slot of match.header.slots) {
        const record = (botRecords[slot.bot ?? '?'] ??= { played: 0, won: 0 });
        record.played++;
        record.won += slot.team === state.winner ? 1 : 0;
      }
      const winner = state.winner >= 0 ? TEAM[state.winner] : '-';
      options.onGame?.(
        `${map} seed ${seed}: ${winner} by ${wonBy} at ${clock(state.tick)} ` +
          `hearth ${state.hearth} wicks ${state.wicks}`,
      );
    }
  }

  const matches = lengths.length;
  const medianTicks = median(lengths);
  const winRate = (record: { played: number; won: number }) => record.won / record.played;
  const botWinRate = Object.fromEntries(
    Object.entries(botRecords)
      .sort(([, a], [, b]) => winRate(b) - winRate(a))
      .map(([bot, record]) => [bot, { played: record.played, winRate: Number(winRate(record).toFixed(2)) }]),
  );
  return {
    games: matches,
    size,
    tiers,
    maps,
    roster: options.roster ?? (options.lineup === 'human' ? 'human-like' : 'default'),
    winShare: Object.fromEntries(
      Object.entries(winsBy).map(([winBy, count]) => [winBy, Number((count / matches).toFixed(2))]),
    ),
    teamWins: { dusk: teamWins[0], dawn: teamWins[1] },
    medianLength: clock(medianTicks),
    shortest: clock(Math.min(...lengths)),
    longest: clock(Math.max(...lengths)),
    perMap,
    botWinRate,
    targetMisses: missedTargets(winsBy, matches, medianTicks),
    seconds: (Date.now() - startedAt) / 1000,
  };
}

// ------------------------------------------------------------------ tune sweep

export interface TuneSweepRequest {
  /** a tuning key, e.g. "pod.regrowTicks", swept over `range` */
  param?: string;
  range?: string;
  /** a target to call out per config: a win condition, "median", "comeback" or "first blood" */
  target?: string;
  /** extra configs, as tools/tune-sweep.ts takes them ("a.b=1,c=2") */
  sets?: string[];
  games?: number;
  size?: number;
  seed?: number;
  maps?: string;
  lineup?: LineupKind;
}

const MAX_RANGE_VALUES = 200;
// "from:to:step" is this CLI's own notation (AGENTS.md §5 `--range`), so it is parsed here.
const RANGE_PATTERN = /^(-?[\d.]+)(?::|\.\.)(-?[\d.]+)(?::(-?[\d.]+))?$/;

/** "600:1200:300" (from:to:step), "1..5" (step 1) or "600,900,1200". */
export function parseRange(value: string): number[] {
  const found = RANGE_PATTERN.exec(value.trim());
  if (!found) {
    const listed = value.split(',').map(Number);
    if (listed.some((number) => !Number.isFinite(number))) {
      throw new Error(`bad range ${value}; use from:to:step or a,b,c`);
    }
    return listed;
  }
  const from = Number(found[1]);
  const to = Number(found[2]);
  const step = Number(found[3] ?? 1);
  if (!(step > 0) || to < from) {
    throw new Error(`bad range ${value}`);
  }
  const values: number[] = [];
  for (let index = 0; index < MAX_RANGE_VALUES; index++) {
    // computed from the start each time, and rounded, so 0.1 steps do not drift
    const next = Number((from + index * step).toFixed(6));
    if (next > to) {
      break;
    }
    values.push(next);
  }
  return values;
}

/**
 * One tune-sweep config per value of `param` in `range` (plus any `sets`), scored against
 * data/balance-targets.json. `target` adds a line per config saying whether that target is met.
 * It proposes; a human edits data/tuning.json.
 */
export function tuneSweep(request: TuneSweepRequest): string {
  const sets = [...(request.sets ?? [])];
  if (request.param) {
    for (const value of parseRange(request.range ?? '')) {
      sets.push(`${request.param}=${value}`);
    }
  }
  const mapNames = request.maps ?? 'all';
  const options: SweepOptions = {
    sets,
    games: request.games ?? 8,
    size: request.size ?? 4,
    seed: request.seed ?? 300,
    maps: mapNames === 'all' ? Object.keys(MAPS) : mapNames.split(','),
    lineup: request.lineup,
  };
  const results = runSweep(options);
  const report = results.map((result) => formatSweep(result, options));
  const target = request.target?.toLowerCase();
  if (target) {
    report.push('', `target ${request.target}:`);
    for (const result of results) {
      const miss = result.misses.find((candidate) => candidate.target.startsWith(target));
      const verdict = miss ? `MISSES ${miss.target} ${miss.value}` : 'met';
      report.push(`  [${result.spec || 'current tuning'}]  ${verdict}`);
    }
  }
  return `${report.join('\n')}\n`;
}
