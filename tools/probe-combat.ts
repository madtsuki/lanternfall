// Combat balance probe: win-condition share plus per-game kill counts by cause. npx tsx tools/probe-combat.ts [games] [seed]
import { runHeadless } from '../src/net/match';
const games = Number(process.argv[2] ?? 120),
  seed0 = Number(process.argv[3] ?? 500),
  map = process.argv[4] ?? 'night_garden';
const win: Record<string, number> = {},
  c: Record<string, number> = {};
let ticks = 0;
for (let g = 0; g < games; g++) {
  const m = runHeadless(seed0 + g, 5, 60 * 60 * 8, ['silver', 'silver'], map);
  ticks += m.s.tick;
  win[m.s.winBy || 'none'] = (win[m.s.winBy || 'none'] ?? 0) + 1;
  for (const l of m.log) {
    if (l.t !== 'ev') continue;
    const e = l as unknown as Record<string, string>;
    const k = e.e === 'kill' ? `kill ${e.form} by ${e.cause}` : e.e;
    if (e.e === 'kill' || e.e === 'whiff' || e.e === 'shot' || e.e === 'clash' || e.e === 'block')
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
