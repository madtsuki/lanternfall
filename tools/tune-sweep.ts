// tune sweep (AGENTS.md §5, §7): bot matches under tuning overrides, scored against data/balance-targets.json.
//   npx tsx tools/tune-sweep.ts [--set "pod.regrowTicks=900,hearth.socketsBase=12"] [--games 8] [--maps all|a,b] [--size 4] [--seed 300]
// Each --set is one config (repeat --set to compare several; no --set = current tuning). Prints, per config:
// win-condition shares, median match length, comeback rate at 120 s, first-blood -> win correlation, and which
// targets miss. It proposes nothing on its own: a human picks the config and edits data/tuning.json.
import tuningJson from '../data/tuning.json';
import targets from '../data/balance-targets.json';
import { Match, lineup } from '../src/net/match';
import { makeWorld, MAPS, TuningJson } from '../src/sim/world';
import { progress, SIM_VERSION } from '../src/sim/sim';

const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const sets = argv.flatMap((a, i) => (a === '--set' ? [argv[i + 1]] : []));
const GAMES = Number(arg('games', '8')), SIZE = Number(arg('size', '4')), SEED = Number(arg('seed', '300'));
const MAPLIST = arg('maps', 'all') === 'all' ? Object.keys(MAPS) : arg('maps', '').split(',');

function apply(base: TuningJson, spec: string): TuningJson {
  const t = structuredClone(base) as unknown as Record<string, Record<string, number>>;
  for (const kv of spec.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [path, v] = kv.split('=');
    const [a, b] = path.split('.');
    if (!(a in t) || (b && !(b in t[a]))) throw new Error(`unknown tuning key ${path}`);
    if (b) t[a][b] = Number(v); else (t as unknown as Record<string, number>)[a] = Number(v);
  }
  return t as unknown as TuningJson;
}

const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const pct = (x: number) => `${(100 * x).toFixed(0)}%`;

for (const spec of sets.length ? sets : ['']) {
  const tun = apply(tuningJson, spec);
  const wins: Record<string, number> = { snuff: 0, harvest: 0, procession: 0, constellation: 0, timeout: 0 };
  const lens: number[] = []; const perMap: Record<string, Record<string, number>> = {};
  let comebackN = 0, comebacks = 0, fbN = 0, fbWins = 0;
  for (const map of MAPLIST) {
    const w = makeWorld(map, tun);
    perMap[map] = {};
    for (let g = 0; g < GAMES; g++) {
      const seed = SEED + g;
      const m = new Match({ t: 'header', v: 1, game: 'lanternfall', sim: SIM_VERSION, tuning: tun.version, tuningHash: w.tuningHash, map, seed, slots: lineup(seed, SIZE), hashEvery: 60 }, w);
      let leader = -1, firstBlood = -1;
      while (m.s.winner < 0 && m.s.tick < 60 * 60 * 10) {
        for (const e of m.tick()) if (e.e === 'kill' && firstBlood < 0 && typeof e.by === 'number' && e.by >= 0) firstBlood = m.s.players[e.by as number].team;
        if (m.s.tick === 7200) {
          // leader = the team furthest along its best win condition
          const pr = progress(m.s, w).map((p) => Math.max(p.snuff, p.harvest, p.procession, p.constellation));
          leader = pr[0] > pr[1] + 0.05 ? 0 : pr[1] > pr[0] + 0.05 ? 1 : -1;
        }
      }
      const by = m.s.winner < 0 ? 'timeout' : m.s.winBy;
      wins[by]++; perMap[map][by] = (perMap[map][by] ?? 0) + 1;
      lens.push(m.s.tick / 60);
      if (leader >= 0 && m.s.winner >= 0) { comebackN++; if (m.s.winner !== leader) comebacks++; }
      if (firstBlood >= 0 && m.s.winner >= 0) { fbN++; if (m.s.winner === firstBlood) fbWins++; }
    }
  }
  const n = lens.length, med = median(lens);
  const share = Object.fromEntries(Object.entries(wins).map(([k, v]) => [k, v / n]));
  const miss: string[] = [];
  for (const [k, [lo, hi]] of Object.entries(targets.winShare)) if (share[k] < lo || share[k] > hi) miss.push(`${k} ${pct(share[k])}`);
  if (med < targets.medianMatchSeconds[0] || med > targets.medianMatchSeconds[1]) miss.push(`median ${med.toFixed(0)}s`);
  const cb = comebacks / Math.max(1, comebackN), fb = fbWins / Math.max(1, fbN);
  if (cb < targets.comebackRateAt120s.min) miss.push(`comeback ${pct(cb)}`);
  if (fb > targets.firstBloodWinCorrelation.max) miss.push(`first blood ${pct(fb)}`);
  console.log(`\n[${spec || 'current tuning'}]  ${n} matches (${MAPLIST.length} maps x ${GAMES}, ${SIZE}v${SIZE})`);
  console.log(`  wins  ${Object.entries(share).map(([k, v]) => `${k} ${pct(v)}`).join('  ')}`);
  console.log(`  median ${med.toFixed(0)} s (p25 ${median(lens.filter((x) => x <= med)).toFixed(0)}, p75 ${median(lens.filter((x) => x >= med)).toFixed(0)})  comeback@120s ${pct(cb)} (n ${comebackN})  first-blood wins ${pct(fb)}`);
  console.log(`  per map  ${Object.entries(perMap).map(([mp, v]) => `${mp}: ${Object.entries(v).map(([k, c]) => `${k[0]}${c}`).join(' ')}`).join(' | ')}`);
  console.log(`  ${miss.length ? 'MISSES ' + miss.join(', ') : 'all targets met'}`);
}
