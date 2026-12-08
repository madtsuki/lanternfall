// Aggregate event stats over N bot games: npm run cli is for single runs; this is for tuning.
import { runHeadless } from '../src/net/match';
const games = Number(process.argv[2] ?? 30);
const c: Record<string, number> = {};
for (let g = 0; g < games; g++) {
  const m = runHeadless(100 + g, 5);
  for (const l of m.log) {
    if (l.t !== 'ev') continue;
    const e = l as unknown as Record<string, string>;
    const k = e.e === 'kill' ? `kill ${e.form} by ${e.cause}` : e.e;
    c[k] = (c[k] ?? 0) + 1;
  }
}
console.log(
  Object.entries(c)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${(v / games).toFixed(1).padStart(6)}  ${k}`)
    .join('\n'),
);
