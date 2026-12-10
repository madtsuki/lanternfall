// What one room in play costs the relay, and so how many rooms one process can step: the relay runs every room's
// canonical sim at 60 Hz on one core, bots included. Run it on the machine the relay runs on; MAX_ROOMS comes
// from its answer (apps/server/config.ts). Matches here are all bots, the dearest kind: a bot's thinking is most
// of a tick, and a slot a person plays costs the relay almost nothing.
//   npx tsx tools/dev/room-cost.ts [matches per size]
import { runHeadless } from '../../src/net/match';

const TICKS_A_SECOND = 60;
const matchesPerSize = Number(process.argv[2] ?? 4);

// one match first, so the JIT has seen the code before anything is timed
runHeadless(5, 3);
for (const size of [2, 3, 5]) {
  let ticks = 0;
  const startedAt = performance.now();
  for (let seed = 11; seed < 11 + matchesPerSize; seed++) {
    ticks += runHeadless(seed, size).s.tick;
  }
  const msPerTick = (performance.now() - startedAt) / ticks;
  const coreShare = (msPerTick * TICKS_A_SECOND) / 1000;
  const roomsAtHalfLoad = Math.floor(0.5 / coreShare);
  console.log(
    `${size}v${size}: ${msPerTick.toFixed(4)} ms a tick, ${(coreShare * 100).toFixed(2)}% of a core a room, ` +
      `${roomsAtHalfLoad} rooms in play at half a core`,
  );
}
