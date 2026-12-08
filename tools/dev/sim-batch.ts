// Batch sim worker: plays bot matches and prints one JSON line per match with outcome, timeline and sanity checks.
//   npx tsx tools/dev/sim-batch.ts --size 4 --map night_garden --games 10 --seed 5000 [--tiers silver,silver] [--chaos] [--set k=v,...] [--mapfile variant.json]
// --mapfile plays a map JSON from disk (e.g. a gen-maps variant) instead of the built-in one with that id.
// Checks every tick: no NaN / non-integer positions, nobody out of the world, no exception. Reports anything odd in `issues`.
import tuningJson from '../../data/tuning.json';
import { Match, lineup } from '../../src/net/match';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { parseTiers } from '../session';
import { applyTuning } from '../tune-sweep';
import { makeWorld, TuningJson, GameMap } from '../../src/sim/world';
import { SIM_VERSION } from '../../src/sim/sim';
import { FP, wdx } from '../../src/sim/world';
import { progress, isWalker } from '../../src/sim/sim';
import type { Tier } from '../../src/ai/bot';

const { values: args } = parseArgs({
  options: {
    size: { type: 'string', default: '4' },
    games: { type: 'string', default: '10' },
    seed: { type: 'string', default: '5000' },
    map: { type: 'string', default: 'night_garden' },
    tiers: { type: 'string', default: 'silver,silver' },
    chaos: { type: 'boolean', default: false },
    set: { type: 'string', default: '' },
    mapfile: { type: 'string', default: '' },
  },
});
const SIZE = Number(args.size);
const GAMES = Number(args.games);
const SEED = Number(args.seed);
const MAP = args.map;
const tiers = parseTiers(args.tiers);
const CHAOS = args.chaos;
const MAX = 60 * 60 * 10;
const SET = args.set;
const MAPFILE = args.mapfile;
const W = makeWorld(
  MAPFILE ? (JSON.parse(fs.readFileSync(MAPFILE, 'utf8')) as GameMap) : MAP,
  applyTuning(tuningJson, SET),
);

for (let g = 0; g < GAMES; g++) {
  const seed = SEED + g;
  const slots = lineup(seed, SIZE, [], tiers);
  if (CHAOS)
    slots.forEach((s, i) => {
      if (i % 2 === 1) s.bot = 'chaos';
    });
  const m = new Match(
    {
      t: 'header',
      v: 1,
      game: 'lanternfall',
      sim: SIM_VERSION,
      tuning: W.tuningVersion,
      tuningHash: W.tuningHash,
      map: MAP,
      seed,
      slots,
      hashEvery: 60,
    },
    W,
  );
  const issues: string[] = [];
  const kills: Record<string, number> = {};
  const evc: Record<string, number> = {};
  const N = m.s.players.length;
  const still = new Array(N).fill(0);
  const maxStill = new Array(N).fill(0);
  const lastPos = m.s.players.map((p) => [p.x, p.y]);
  const ride: Record<string, number> = {};
  let firstBlood = -1,
    leader120 = -1,
    prog120: number[][] = [];
  // seed supply: ticks each team's half had no seed to pick up (pods and loose seeds; the centre pod counts for both)
  const dry = [0, 0];
  const mid = 960 * FP,
    dusk = m.w.hearths[0].x < mid ? -1 : 1;
  const sideOf = (x: number) => (x === mid ? 2 : (x < mid ? -1 : 1) === dusk ? 0 : 1);
  const t0 = Date.now();
  try {
    while (m.s.winner < 0 && m.s.tick < MAX) {
      const ev = m.tick();
      for (const e of ev) {
        evc[e.e] = (evc[e.e] ?? 0) + 1;
        if (e.e === 'kill') {
          const k = `${e.form} by ${e.cause}`;
          kills[k] = (kills[k] ?? 0) + 1;
          if (firstBlood < 0 && typeof e.by === 'number' && e.by >= 0) firstBlood = m.s.players[e.by].team;
        }
      }
      {
        const have = [0, 0];
        for (const pd of m.s.pods)
          if (pd.seeds > 0) {
            const sd = sideOf(pd.x);
            if (sd === 2) have[0] = have[1] = 1;
            else have[sd] = 1;
          }
        for (const sd of m.s.loose) {
          const k = sideOf(sd.x);
          if (k === 2) have[0] = have[1] = 1;
          else have[k] = 1;
        }
        if (!have[0]) dry[0]++;
        if (!have[1]) dry[1]++;
      }
      if (m.s.beetle.rider >= 0) {
        const f = m.s.players[m.s.beetle.rider].form;
        ride[f] = (ride[f] ?? 0) + 1;
      }
      for (const p of m.s.players) {
        for (const k of ['x', 'y', 'vx', 'vy'] as const)
          if (!Number.isInteger(p[k])) {
            issues.push(`t${m.s.tick} p${p.slot} ${k}=${p[k]}`);
          }
        if (p.alive && (p.y < -200 * FP || p.y > 1300 * FP))
          issues.push(`t${m.s.tick} p${p.slot} y out ${p.y / FP}`);
        const [lx, ly] = lastPos[p.slot];
        if (
          p.alive &&
          !p.riding &&
          p.dep === 0 &&
          p.kiln < 0 &&
          Math.abs(wdx(lx, p.x)) < FP &&
          Math.abs(ly - p.y) < FP
        )
          still[p.slot]++;
        else still[p.slot] = 0;
        maxStill[p.slot] = Math.max(maxStill[p.slot], still[p.slot]);
        lastPos[p.slot] = [p.x, p.y];
      }
      if (m.s.tick === 7200) {
        prog120 = progress(m.s, m.w).map((p) => [p.snuff, p.harvest, p.procession, p.constellation]);
        const pr = prog120.map((a) => Math.max(...a));
        leader120 = pr[0] > pr[1] + 0.05 ? 0 : pr[1] > pr[0] + 0.05 ? 1 : -1;
      }
      if (issues.length > 20) break;
    }
  } catch (e) {
    issues.push(`EXC t${m.s.tick}: ${(e as Error).stack?.split('\n').slice(0, 4).join(' | ')}`);
  }
  const stuckBots = m.s.players
    .map((p, i) => ({ i, form: p.form, bot: slots[i].bot, s: maxStill[i] / 60 }))
    .filter((x) => x.s >= 20);
  const fin = progress(m.s, m.w).map((p) =>
    [p.snuff, p.harvest, p.procession, p.constellation].map((x) => +x.toFixed(2)),
  );
  console.log(
    JSON.stringify({
      map: MAP,
      size: SIZE,
      seed,
      tiers,
      chaos: CHAOS,
      winner: m.s.winner,
      by: m.s.winner < 0 ? 'timeout' : m.s.winBy,
      sec: Math.round(m.s.tick / 60),
      leader120,
      prog120,
      fin,
      firstBlood,
      wicks: m.s.wicks,
      hearth: m.s.hearth,
      kills,
      evc,
      ride,
      stuck: stuckBots,
      dry: dry.map((d) => +(d / Math.max(1, m.s.tick)).toFixed(3)),
      bots: slots.map((s) => `${s.team}${s.role[0]}:${s.bot}`),
      issues,
      ms: Date.now() - t0,
    }),
  );
}
