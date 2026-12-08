// Melee accuracy probe: how often bot Lance thrusts and Matriarch dives connect. npx tsx tools/dev/probe-melee.ts [games] [seed]
import { runHeadless } from '../../src/net/match';
const games = Number(process.argv[2] ?? 40),
  seed0 = Number(process.argv[3] ?? 700);
const maps = ['night_garden', 'hollow_oak', 'firefly_steps', 'rootfall', 'toadstool_ring'];
const c: Record<string, number> = {};
const win: Record<string, number> = {};
let ticks = 0;
for (let g = 0; g < games; g++) {
  const m = runHeadless(seed0 + g, 2 + (g % 4), 60 * 60 * 9, ['silver', 'silver'], maps[g % maps.length]);
  ticks += m.s.tick;
  win[m.s.winBy || 'none'] = (win[m.s.winBy || 'none'] ?? 0) + 1;
  for (const l of m.log) {
    if (l.t !== 'ev') continue;
    const e = l as unknown as Record<string, string>;
    const k = e.e === 'kill' ? `kill by ${e.cause}` : e.e;
    if (['kill', 'whiff', 'dive', 'strike', 'beetle_mount', 'tug', 'dismount'].includes(e.e))
      c[k] = (c[k] ?? 0) + 1;
  }
}
console.log(
  'wins',
  Object.entries(win)
    .map(([k, v]) => `${k} ${(v / games).toFixed(2)}`)
    .join('  '),
  ` | avg ${(ticks / games / 3600).toFixed(2)} min`,
);
console.log(
  Object.entries(c)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${(v / games).toFixed(2).padStart(7)}  ${k}`)
    .join('\n'),
);
console.log(
  `lance kills per strike ${((c['kill by lance'] ?? 0) / (c.strike || 1)).toFixed(2)}, dive whiff rate ${((c.whiff ?? 0) / (c.dive || 1)).toFixed(2)}`,
);
