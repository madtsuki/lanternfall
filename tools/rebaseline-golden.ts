// Re-records tests/golden/*.ndjson from their headers (same seed, size, map, bots) at the current sim version.
// Use only when a sim change is meant to change outcomes; say why in the commit. npx tsx tools/rebaseline-golden.ts
import fs from 'node:fs';
import path from 'node:path';
import { runHeadless } from '../src/net/match';

const dir = path.join(import.meta.dirname, '..', 'tests', 'golden');
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ndjson'))) {
  const h = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').split('\n')[0]);
  const size = h.slots.filter((s: { team: number }) => s.team === 0).length;
  const m = runHeadless(h.seed, size, undefined, undefined, h.map);
  fs.writeFileSync(path.join(dir, f), m.ndjson());
  console.log(f, m.s.tick, 'ticks');
}
