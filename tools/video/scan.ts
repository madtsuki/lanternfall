// Find bot matches worth filming: how each one was won, how long it took, and when the notable events happen.
// npx tsx tools/video/scan.ts [seeds=40] [size=4] [tier=gold]
import { Match, lineup } from '../../src/net/match';
import { MAPS } from '../../src/sim/world';
import type { Tier } from '../../src/ai/bot';

const N = Number(process.argv[2] ?? 40),
  SIZE = Number(process.argv[3] ?? 4),
  TIER = (process.argv[4] ?? 'gold') as Tier;
const rows: unknown[] = [];
for (const map of Object.keys(MAPS)) {
  for (let seed = 1; seed <= N; seed++) {
    const m = Match.create(seed, lineup(seed, SIZE, [], [TIER, TIER]), 'node', map);
    const first: Record<string, number> = {};
    let matKills = 0,
      mounts = 0,
      lit = 0,
      deposits = 0;
    while (m.s.winner < 0 && m.s.tick < 60 * 60 * 8) {
      for (const e of m.tick()) {
        if (!(e.e in first)) first[e.e] = e.tick;
        if (e.e === 'wick_lost') matKills++;
        if (e.e === 'beetle_mount') mounts++;
        if (e.e === 'stone_lit') lit++;
        if (e.e === 'deposit') deposits++;
      }
    }
    rows.push({
      map,
      seed,
      by: m.s.winBy,
      winner: m.s.winner,
      secs: Math.round(m.s.tick / 60),
      matKills,
      mounts,
      lit,
      deposits,
      first: {
        transform: first.transform,
        wick_lost: first.wick_lost,
        beetle_mount: first.beetle_mount,
        stone_lit: first.stone_lit,
        deposit: first.deposit,
      },
    });
  }
}
for (const r of rows) console.log(JSON.stringify(r));
