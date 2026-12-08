// How well bot Matriarchs defend and read risk (AGENTS.md §7). Runs bot matches and measures:
//   stone defense  every time a team starts lighting a moonstone that isn't theirs while the other team's Matriarch is
//                  alive and within 700 px: did it get lit anyway ("lost"), or stopped ("saved")?
//   standoff s/m   seconds per match both Matriarchs spent within 300 px of each other, neither diving for 1 s, while
//                  something was being taken within 400 px of them (a stone lighting, a carrier, a rider, a tug): the dance
//   tier head to head  --tiers gold,bronze puts one tier on each side (alternating), and reports wins per tier
//   npx tsx tools/probe-defense.ts [--games 8] [--size 4] [--maps all|a,b] [--tier silver] [--tiers gold,bronze] [--vs | --baseline]
// --vs puts tools/baseline/bot.ts (a frozen copy) on one side, alternating; --baseline plays it on both
import { Match, lineup } from '../src/net/match';
import { MAPS, FP, wdx } from '../src/sim/world';
import { Tier } from '../src/ai/bot';
import { Bot as BaseBot } from './baseline/bot';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const GAMES = Number(arg('games', '8')),
  SIZE = Number(arg('size', '4')),
  TIER = arg('tier', 'silver') as Tier;
const TIERS = arg('tiers', '').split(',').filter(Boolean) as Tier[];
const MAPLIST = arg('maps', 'all') === 'all' ? Object.keys(MAPS) : arg('maps', '').split(',');
const VS = process.argv.includes('--vs'),
  ALLBASE = process.argv.includes('--baseline');

const d = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(wdx(a.x, b.x)), Math.abs(a.y - b.y)) / FP;
type Side = {
  saved: number;
  lost: number;
  stand: number;
  standStone: number;
  wicks: number;
  kills: number;
  wins: number;
  matches: number;
};
const mk = (): Side => ({
  saved: 0,
  lost: 0,
  stand: 0,
  standStone: 0,
  wicks: 0,
  kills: 0,
  wins: 0,
  matches: 0,
});
const sides: Record<string, Side> = {};
const side = (k: string) => (sides[k] ??= mk());
let n = 0,
  ticks = 0,
  clashes = 0;
const deaths: Record<string, number> = {};
const by: Record<string, number> = {};

for (const map of MAPLIST)
  for (let gi = 0; gi < GAMES; gi++) {
    const seed = 2000 + gi * 13 + MAPLIST.indexOf(map) * 101;
    const flip = gi % 2;
    const tiers: [Tier, Tier] =
      TIERS.length === 2 ? (flip ? [TIERS[1], TIERS[0]] : [TIERS[0], TIERS[1]]) : [TIER, TIER];
    const m = Match.create(seed, lineup(seed, SIZE, [], tiers), 'node', map);
    const baseTeam = VS ? (flip ? 0 : 1) : -1;
    if (VS || ALLBASE)
      m.header.slots.forEach((sl, i) => {
        if ((ALLBASE || sl.team === baseTeam) && sl.kind === 'bot')
          (m.bots as unknown[])[i] = new BaseBot(i, sl.bot ?? 'opportunist', sl.tier ?? 'silver', seed);
      });
    const label = (team: number) =>
      VS ? (team === baseTeam ? 'baseline' : 'new') : TIERS.length === 2 ? tiers[team] : `team${team}`;
    const s = m.s;
    const queens = [0, 1].map((t) => s.players.find((p) => p.team === t && p.form === 'matriarch')!);
    // per stone: the team lighting it and whether a defender was close at any point
    const win: { team: number; near: boolean }[] = s.stones.map(() => ({ team: -1, near: false }));
    const lastDive = [-999, -999];
    for (const t of [0, 1]) side(label(t)).matches++;
    while (s.winner < 0 && s.tick < 60 * 60 * 8) {
      const ev = m.tick();
      for (const e of ev) {
        if (e.e === 'dive') {
          const p = s.players[e.slot as number];
          if (p.form === 'matriarch') lastDive[p.team] = s.tick;
        }
        if (e.e === 'wick_lost') side(label(e.team === 'dusk' ? 0 : 1)).wicks++;
        if (e.e === 'kill' && e.form === 'matriarch') {
          type BV = { press?: boolean; goal: { k: string; target: number } } | null;
          const v = m.bots[e.victim as number] as unknown as BV,
            kb = m.bots[e.by as number] as unknown as BV;
          const tgt = (b: BV) =>
            b
              ? `${b.goal.k}${b.goal.k === 'hunt' ? ':' + s.players[b.goal.target].form : ''}${b.press ? '!' : ''}`
              : 'human';
          const k = `${label(s.players[e.victim as number].team).padEnd(8)} ${String(e.cause).padEnd(5)} victim ${tgt(v).padEnd(16)} killer ${tgt(kb)}`;
          deaths[k] = (deaths[k] ?? 0) + 1;
        }
        if (e.e === 'clash') clashes++;
        if (e.e === 'kill' && s.players[e.by as number]?.form === 'matriarch')
          side(label(s.players[e.by as number].team)).kills++;
        if (e.e === 'stone_lit') {
          const st = win[e.stone as number];
          if (st.team >= 0 && st.near) side(label(1 - st.team)).lost++;
          st.team = -1;
          st.near = false;
        }
      }
      s.stones.forEach((st, i) => {
        const w = win[i];
        if (st.progTeam < 0 || st.owner === st.progTeam) {
          if (w.team >= 0 && w.near) side(label(1 - w.team)).saved++;
          w.team = -1;
          w.near = false;
          return;
        }
        if (w.team !== st.progTeam) {
          if (w.team >= 0 && w.near) side(label(1 - w.team)).saved++;
          w.team = st.progTeam;
          w.near = false;
        }
        const q = queens[1 - st.progTeam];
        if (q.alive && d(q, st) < 700) w.near = true;
      });
      // the dance: both alive, close, no dive for a second, and something of either side's is moving
      const [a, b] = queens;
      if (a.alive && b.alive && d(a, b) < 300 && s.tick - Math.max(...lastDive) > 60) {
        // something is being taken right beside them: a stone lighting, a rider, a tug, or a carrier, within 400 px
        const by = (o: { x: number; y: number }) => d(o, a) < 400 || d(o, b) < 400;
        const stone = s.stones.some((st) => st.progTeam >= 0 && st.prog > 0 && by(st));
        const busy = stone || s.players.some((p) => p.alive && (p.riding || p.tug || p.carrying) && by(p));
        if (busy) for (const t of [0, 1]) side(label(t)).stand++;
        if (stone) for (const t of [0, 1]) side(label(t)).standStone++;
      }
    }
    by[s.winBy || 'timeout'] = (by[s.winBy || 'timeout'] ?? 0) + 1;
    if (s.winner >= 0) side(label(s.winner)).wins++;
    ticks += s.tick;
    n++;
  }

console.log(
  `${n} matches ${SIZE}v${SIZE} on ${MAPLIST.join(',')}, ${TIERS.length === 2 ? TIERS.join(' vs ') : TIER}${VS ? ', new vs baseline' : ''} · avg ${(ticks / n / 60).toFixed(0)} s · ${JSON.stringify(by)}`,
);
for (const [k, v] of Object.entries(sides)) {
  const tot = v.saved + v.lost;
  console.log(
    `${k.padEnd(9)} wins ${String(v.wins).padStart(3)}/${v.matches}  stones defended ${tot ? ((100 * v.saved) / tot).toFixed(0) : '-'}% of ${tot}  standoff ${(v.stand / 60 / v.matches).toFixed(1)} s/match (${(v.standStone / 60 / v.matches).toFixed(1)} over a stone)  queen kills ${(v.kills / v.matches).toFixed(1)}  wicks lost ${(v.wicks / v.matches).toFixed(1)}`,
  );
}
console.log(`clashes ${(clashes / n).toFixed(1)}/match; queen deaths per match:`);
for (const [k, v] of Object.entries(deaths)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 14))
  console.log(`  ${(v / n).toFixed(2)}  ${k}`);
