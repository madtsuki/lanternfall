// How bots fare going for the beetle: per map and form, approaches within 160 px that end in a mount, and what got in
// the way (thrown by a mushroom, dropped through the floor, beetle taken, gave up).
//   npx tsx tools/dev/probe-board.ts [games] [map...]
import { Match, lineup } from '../../src/net/match';
import { MAPS, FP, FLOOR, wdx } from '../../src/sim/world';
import { isWalker } from '../../src/sim/sim';

const games = Number(process.argv[2] ?? 6);
const maps = process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(MAPS);
type Tally = { tries: number; mounts: number; bounced: number; fell: number; taken: number; gaveUp: number };
const tallies = new Map<string, Tally>();
for (const map of maps)
  for (let g = 0; g < games; g++) {
    const seed = 7300 + g;
    const match = Match.create(seed, lineup(seed, 4), 'node', map);
    const open = new Map<number, { key: string; bounced: boolean; fell: boolean }>();
    while (match.s.winner < 0 && match.s.tick < 60 * 60 * 6) {
      const events = match.tick();
      for (const p of match.s.players) {
        const bot = match.bots[p.slot];
        if (!bot || p.form === 'matriarch') continue;
        const goal = (bot as unknown as { goal: { k: string } }).goal.k;
        const near =
          p.alive && Math.abs(wdx(p.x, match.s.beetle.x)) < 160 * FP && Math.abs(p.y - FLOOR) < 200 * FP;
        const tryNow = goal === 'beetle' && near && !p.riding;
        const cur = open.get(p.slot);
        const key = `${map} ${isWalker(p.form) ? 'walker' : 'ember'}`;
        if (!tallies.has(key))
          tallies.set(key, { tries: 0, mounts: 0, bounced: 0, fell: 0, taken: 0, gaveUp: 0 });
        const tally = tallies.get(key)!;
        const mine = events.filter((e) => (e as { slot?: number }).slot === p.slot);
        if (cur) {
          if (mine.some((e) => e.e === 'bounce')) cur.bounced = true;
          if (p.y < FLOOR - 400 * FP) cur.fell = true;
          if (p.riding || mine.some((e) => e.e === 'tug')) {
            tally.mounts++;
            open.delete(p.slot);
          } else if (!tryNow) {
            if (cur.bounced) tally.bounced++;
            else if (cur.fell) tally.fell++;
            else if (match.s.beetle.rider >= 0) tally.taken++;
            else tally.gaveUp++;
            open.delete(p.slot);
          }
        } else if (tryNow) {
          tally.tries++;
          open.set(p.slot, { key, bounced: false, fell: false });
        }
      }
    }
  }
for (const [key, t] of tallies) console.log(key.padEnd(24), JSON.stringify(t));
