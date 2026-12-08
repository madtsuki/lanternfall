// Bot quality report (AGENTS.md §7): runs bot matches and measures how well bots move and decide, not just who wins.
//   npx tsx tools/bot-eval.ts [--games 12] [--size 4] [--maps all|night_garden,...] [--vs baseline] [--tier silver] [--spots]
// --vs baseline puts tools/baseline/bot.ts (a frozen copy of the previous bots) on Dawn, so a change can be judged head-to-head.
// Metrics, per role:
//   stuck%     share of active time a bot with a goal moved less than 24 px in 2 s (not riding, depositing, in a kiln
//              or holding a moonstone on purpose)
//   switch/min goal changes per minute; flip/min = returning to a goal dropped within the last 3 s (dithering)
//   rev/min    left<->right reversals per minute while walking (jitter)
//   goals      per goal kind: started, done %, median seconds to done
import { parseArgs } from 'node:util';
import { median as sampleMedian } from 'simple-statistics';
import { Match, lineup } from '../src/net/match';
import { parseMaps, parseTiers } from './session';
import { MAPS, FP, TILE, wdx } from '../src/sim/world';
import { Ev, isWalker, B } from '../src/sim/sim';
import { Bot as BaseBot } from './baseline/bot';

const { values: args } = parseArgs({
  options: {
    games: { type: 'string', default: '12' },
    size: { type: 'string', default: '4' },
    tier: { type: 'string', default: 'silver' },
    maps: { type: 'string', default: 'all' },
    vs: { type: 'string', default: '' },
    spots: { type: 'boolean', default: false },
  },
});
const GAMES = Number(args.games);
const SIZE = Number(args.size);
const TIER = parseTiers(args.tier)[0];
const MAPLIST = parseMaps(args.maps);
const VS = args.vs;
const SPOTS = args.spots;

type Role = 'walker' | 'ember' | 'matriarch';
interface Agg {
  active: number;
  stuck: number;
  switches: number;
  flips: number;
  revs: number;
  walkTicks: number;
  kills: number;
  deaths: number;
  goals: Record<string, { n: number; done: number; t: number[] }>;
}
const mk = (): Agg => ({
  active: 0,
  stuck: 0,
  switches: 0,
  flips: 0,
  revs: 0,
  walkTicks: 0,
  kills: 0,
  deaths: 0,
  goals: {},
});
const agg: Record<string, Record<Role, Agg>> = {
  new: { walker: mk(), ember: mk(), matriarch: mk() },
  base: { walker: mk(), ember: mk(), matriarch: mk() },
};
const wins: Record<string, number> = {};
const vsWins = [0, 0];
const winTeam = [0, 0, 0];
let ticks = 0,
  n = 0;
const spots: Record<string, number> = {};
const cause: Record<string, number> = {};

const roleOf = (form: string): Role =>
  form === 'matriarch' ? 'matriarch' : isWalker(form as never) ? 'walker' : 'ember';
/** NaN for no samples: a goal nobody finished prints as NaN s */
const median = (samples: number[]) => (samples.length > 0 ? sampleMedian(samples) : NaN);

/** did this event finish the goal the bot had? */
function finishes(g: { k: string; target: number }, slot: number, e: Ev): boolean {
  switch (g.k) {
    case 'seed':
      return e.e === 'seed_picked' && e.slot === slot;
    case 'deposit':
      return e.e === 'deposit' && e.slot === slot;
    case 'kiln':
      return e.e === 'kiln_enter' && e.slot === slot;
    case 'beetle':
      return (e.e === 'beetle_mount' || e.e === 'tug') && e.slot === slot;
    case 'stone':
      return e.e === 'stone_lit' && e.stone === g.target;
    case 'hunt':
      return e.e === 'kill' && e.victim === g.target && e.by === slot;
    case 'claim':
      return e.e === 'kiln_claimed' && e.kiln === g.target;
    case 'answer':
      return e.e === 'ping_end' && e.slot === g.target && e.why === 'answered';
    default:
      return false;
  }
}

for (const map of MAPLIST)
  for (let gi = 0; gi < GAMES; gi++) {
    const seed = 1000 + gi * 7 + MAPLIST.indexOf(map) * 101;
    const m = Match.create(seed, lineup(seed, SIZE, [], [TIER, TIER]), 'node', map);
    const baseTeam = VS ? (gi % 2 === 0 ? 1 : 0) : -1; // the baseline swaps sides every match
    const side = (slot: number) => (m.s.players[slot].team === baseTeam ? 'base' : 'new');
    if (VS)
      m.header.slots.forEach((sl, i) => {
        if (sl.team === baseTeam && sl.kind === 'bot')
          (m.bots as unknown[])[i] = new BaseBot(i, sl.bot ?? 'opportunist', sl.tier ?? 'silver', seed);
      });
    const N = m.s.players.length;
    const trail: { x: number; y: number }[][] = Array.from({ length: N }, () => []);
    const cur: ({ k: string; target: number; t0: number; a: Agg } | null)[] = new Array(N).fill(null);
    const recent: { key: string; t: number }[][] = Array.from({ length: N }, () => []);
    const lastDir = new Array(N).fill(0);
    while (m.s.winner < 0 && m.s.tick < 60 * 60 * 8) {
      const ev = m.tick();
      const s = m.s;
      for (const e of ev) {
        if (e.e === 'kill') {
          cause[`${roleOf(e.form as string)} by ${e.cause}`] =
            (cause[`${roleOf(e.form as string)} by ${e.cause}`] ?? 0) + 1;
          const v = s.players[e.victim as number];
          agg[side(v.slot)][roleOf(e.form as string)].deaths++;
          const k = s.players[e.by as number];
          if (k) agg[side(k.slot)][roleOf(k.form)].kills++;
        }
        for (let i = 0; i < N; i++) {
          const c = cur[i];
          if (!c) continue;
          if (finishes(c, i, e)) {
            const a = c.a;
            a.goals[c.k].done++;
            a.goals[c.k].t.push((s.tick - c.t0) / 60);
            cur[i] = null;
          }
        }
      }
      for (let i = 0; i < N; i++) {
        const b = m.bots[i] as unknown as { goal: { k: string; target: number }; intent: string } | null,
          p = s.players[i];
        if (!b || !p.alive || p.kiln >= 0) {
          trail[i] = [];
          continue;
        }
        const a = agg[side(i)][roleOf(p.form)];
        a.active++;
        // goal bookkeeping
        const g = b.goal,
          key = `${g.k}:${g.target}`;
        if (!cur[i] || `${cur[i]!.k}:${cur[i]!.target}` !== key) {
          if (cur[i]) a.switches++;
          if (recent[i].some((r) => r.key === key && s.tick - r.t < 180)) a.flips++;
          if (cur[i]) recent[i].push({ key: `${cur[i]!.k}:${cur[i]!.target}`, t: s.tick });
          if (recent[i].length > 8) recent[i].shift();
          cur[i] = { k: g.k, target: g.target, t0: s.tick, a };
          (a.goals[g.k] ??= { n: 0, done: 0, t: [] }).n++;
        }
        // stuck: moved < 24 px in 120 ticks while pursuing something that needs movement
        const tr = trail[i];
        tr.push({ x: p.x, y: p.y });
        if (tr.length > 120) tr.shift();
        const purposeful =
          !p.riding &&
          p.dep === 0 &&
          !p.tug &&
          !['idle', 'ride', 'stone'].includes(g.k) &&
          !(g.k === 'hunt' && p.form === 'matriarch');
        if (purposeful && tr.length === 120) {
          let far = 0;
          for (const q of tr) far = Math.max(far, Math.abs(wdx(tr[0].x, q.x)) + Math.abs(q.y - tr[0].y));
          if (far < 24 * FP) {
            a.stuck++;
            if (SPOTS && s.tick % 30 === 0) {
              const sk = `${map} ${roleOf(p.form)} ${g.k} @${Math.floor(p.x / TILE)},${Math.floor(p.y / TILE)} goal@${Math.floor(g.target >= 0 && g.k === 'claim' ? m.s.kilns[g.target].x / TILE : -1)}`;
              spots[sk] = (spots[sk] ?? 0) + 1;
            }
          }
        }
        if (isWalker(p.form) && p.onGround) {
          a.walkTicks++;
          const d = p.prev & B.L ? -1 : p.prev & B.R ? 1 : 0;
          if (d && lastDir[i] && d !== lastDir[i]) a.revs++;
          if (d) lastDir[i] = d;
        }
      }
    }
    wins[m.s.winBy || 'timeout'] = (wins[m.s.winBy || 'timeout'] ?? 0) + 1;
    winTeam[m.s.winner < 0 ? 2 : m.s.winner]++;
    if (VS && m.s.winner >= 0) vsWins[m.s.winner === baseTeam ? 1 : 0]++;
    ticks += m.s.tick;
    n++;
  }

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const perMin = (a: number, t: number) => (t ? (a / (t / 3600)).toFixed(1) : '-');
console.log(
  `${n} matches, ${SIZE}v${SIZE}, ${TIER}, maps ${MAPLIST.join(',')}${VS ? ', vs baseline (alternating sides)' : ''}`,
);
if (VS) console.log(`HEAD TO HEAD: new ${vsWins[0]} - baseline ${vsWins[1]}`);
console.log(
  `avg length ${(ticks / n / 60).toFixed(0)} s · wins ${JSON.stringify(wins)} · Dusk ${winTeam[0]} Dawn ${winTeam[1]} timeout ${winTeam[2]}`,
);
console.log(
  `deaths: ${Object.entries(cause)
    .sort((x, y) => y[1] - x[1])
    .map(([k, v]) => `${k} ${(v / n).toFixed(1)}`)
    .join(', ')} (per match)`,
);
for (const sd of VS ? ['new', 'base'] : ['new'])
  for (const r of ['walker', 'ember', 'matriarch'] as Role[]) {
    const a = agg[sd][r];
    if (!a.active) continue;
    const gs = Object.entries(a.goals)
      .sort((x, y) => y[1].n - x[1].n)
      .map(([k, v]) => `${k} ${v.n}/${pct(v.done, v.n)}/${median(v.t).toFixed(1)}s`)
      .join('  ');
    console.log(
      `${VS ? sd.padEnd(5) : ''}${r.padEnd(10)} stuck ${pct(a.stuck, a.active).padStart(6)}  switch/min ${perMin(a.switches, a.active).padStart(5)}  flip/min ${perMin(a.flips, a.active).padStart(5)}  rev/min ${perMin(a.revs, a.walkTicks).padStart(5)}  K/D ${a.kills}/${a.deaths}\n           goals: ${gs}`,
    );
  }
if (SPOTS)
  console.log(
    'stuck spots:\n' +
      Object.entries(spots)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 25)
        .map(([k, v]) => `  ${(v / 2).toFixed(0).padStart(4)}s  ${k}`)
        .join('\n'),
  );
