// Agent CLI (AGENTS.md §5). Usage: npm run cli -- <command> [options]
//   match      [--map night_garden] [--seed 1] [--size 5] [--ticks N] [--every 0] [--out log.ndjson] [--tiers silver,silver]
//   observe    --log file --tick N            ASCII state at a tick of a recorded match
//   replay     --log file                     verify every hash in a log
//   tournament [--map night_garden] [--games 40] [--size 5] [--seed 1] [--tiers gold,bronze]
//   slots      [--seed 1] [--size 5]          show the bot line-up for a seed
import fs from 'node:fs';
import { runHeadless, lineup, Match } from '../src/net/match';
import { parseLog, Replayer, verify } from '../src/net/replay';
import { observeAscii } from '../src/sim/observe';
import { TEAM } from '../src/sim/sim';
import type { Tier } from '../src/ai/bot';

const [cmd = 'help', ...rest] = process.argv.slice(2);
const opt = (name: string, d?: string) => { const i = rest.indexOf('--' + name); return i >= 0 ? rest[i + 1] : d; };
const num = (name: string, d: number) => Number(opt(name, String(d)));
const tiers = (opt('tiers', 'silver,silver')!.split(',') as Tier[]) as [Tier, Tier];
const fmt = (t: number) => `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}`;

if (cmd === 'match') {
  const seed = num('seed', 1), size = num('size', 5), every = num('every', 0), max = num('ticks', 60 * 60 * 8);
  const m = Match.create(seed, lineup(seed, size, [], tiers), 'node', opt('map', 'night_garden'));
  while (m.s.winner < 0 && m.s.tick < max) {
    m.tick();
    if (every && m.s.tick % every === 0) console.log(observeAscii(m.s, m.w) + '\n');
  }
  console.log(observeAscii(m.s, m.w));
  const out = opt('out');
  if (out) { fs.writeFileSync(out, m.ndjson()); console.log(`log -> ${out} (${m.log.length} lines)`); }
} else if (cmd === 'observe') {
  const log = parseLog(fs.readFileSync(opt('log')!, 'utf8'));
  const r = new Replayer(log);
  r.seek(num('tick', log.lastTick));
  console.log(observeAscii(r.s, r.w));
} else if (cmd === 'replay') {
  const res = verify(fs.readFileSync(opt('log')!, 'utf8'));
  console.log(JSON.stringify(res));
  process.exitCode = res.ok ? 0 : 1;
} else if (cmd === 'tournament') {
  const games = num('games', 40), size = num('size', 5), seed0 = num('seed', 1);
  const by: Record<string, number> = {}; const wins = [0, 0]; const lens: number[] = [];
  const t0 = Date.now();
  for (let g = 0; g < games; g++) {
    const m = runHeadless(seed0 + g, size, 60 * 60 * 10, tiers, opt('map', 'night_garden'));
    const key = m.s.winner >= 0 ? m.s.winBy : 'timeout';
    by[key] = (by[key] ?? 0) + 1;
    if (m.s.winner >= 0) wins[m.s.winner]++;
    lens.push(m.s.tick);
    if (rest.includes('--verbose')) console.log(`seed ${seed0 + g}: ${m.s.winner >= 0 ? TEAM[m.s.winner] : '-'} by ${key} at ${fmt(m.s.tick)} hearth ${m.s.hearth} wicks ${m.s.wicks}`);
  }
  lens.sort((a, b) => a - b);
  console.log(JSON.stringify({ games, size, tiers, winShare: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, +(v / games).toFixed(2)])), teamWins: { dusk: wins[0], dawn: wins[1] }, medianLength: fmt(lens[lens.length >> 1]), shortest: fmt(lens[0]), longest: fmt(lens[lens.length - 1]), seconds: (Date.now() - t0) / 1000 }, null, 1));
} else if (cmd === 'slots') {
  console.log(JSON.stringify(lineup(num('seed', 1), num('size', 5), [], tiers), null, 1));
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 8).join('\n'));
}
