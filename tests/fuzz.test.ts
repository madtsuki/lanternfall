// Fuzz (AGENTS.md §8): random-input matches on every map at every team size. No exceptions, every number in
// the state stays a finite integer (the sim is fixed-point: a float or NaN is a determinism bug), and every
// match ends. Half the matches are driven by the Chaos bot (data/bots.json, policy random-mask), half by raw
// random masks over every button bit, held for random stretches like a mashing player.
//   npm test                                  50 matches (each map x size 1-5, both drivers), about 10 s
//   FUZZ_MATCHES=10000 npm run test:fuzz      the nightly run (.github/workflows/nightly.yml)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup, type SlotSpec } from '../src/net/match';
import { MAPS } from '../src/sim/world';
import { ALL_BITS } from '../src/sim/bits';
import { verify } from '../src/net/replay';

const MATCHES = Number(process.env.FUZZ_MATCHES ?? 50);
const FIRST_SEED = Number(process.env.FUZZ_SEED ?? 9000);
const MAP_IDS = Object.keys(MAPS);
const SIZES = [1, 2, 3, 4, 5];
/** how often the whole state is checked for non-integers, in ticks */
const CHECK_EVERY = 16;
/** one match in this many has its log replayed and verified */
const VERIFY_EVERY = 25;
/** a raw mask is held for 1 to this many ticks */
const LONGEST_HOLD = 40;

// The test's own seeded generator (mulberry32), so a failing match replays from its seed alone. The sim's
// RNG lives in its state; this one only decides which buttons the fuzzer presses.
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** The first number in `value` that is not a safe integer, as "path = value"; null when all are. */
function firstNonInteger(value: unknown, path = 'state'): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? null : `${path} = ${value}`;
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    const found = firstNonInteger(child, `${path}.${key}`);
    if (found) {
      return found;
    }
  }
  return null;
}

/** Which match the index-th one is: the maps cycle fastest, then the sizes, then the two drivers. */
function plan(index: number) {
  const map = MAP_IDS[index % MAP_IDS.length];
  const size = SIZES[Math.floor(index / MAP_IDS.length) % SIZES.length];
  const rawMasks = Math.floor(index / (MAP_IDS.length * SIZES.length)) % 2 === 1;
  return { map, size, rawMasks, seed: FIRST_SEED + index };
}

function fuzzOne(index: number): Match {
  const { map, size, rawMasks, seed } = plan(index);
  const driver = rawMasks ? 'raw masks' : 'chaos bots';
  const label = `match ${index} (${map} ${size}v${size} seed ${seed}, ${driver}; FUZZ_SEED=${FIRST_SEED})`;

  const slots: SlotSpec[] = lineup(seed, size).map((slot) => {
    if (rawMasks) {
      return { team: slot.team, role: slot.role, kind: 'human' };
    }
    return { ...slot, bot: 'chaos' };
  });
  const match = Match.create(seed, slots, 'node', map);
  const random = seededRandom(seed * 7 + 3);
  const heldMask = slots.map(() => 0);
  const ticksLeft = slots.map(() => 0);
  const mash = (slot: number) => {
    ticksLeft[slot]--;
    if (ticksLeft[slot] <= 0) {
      heldMask[slot] = Math.floor(random() * (ALL_BITS + 1)) & ALL_BITS;
      ticksLeft[slot] = 1 + Math.floor(random() * LONGEST_HOLD);
    }
    return heldMask[slot];
  };

  // the night always ends: daybreak picks a winner, and overtime ends on a coin flip at the latest
  const lastPossibleTick = match.w.tun.daybreak + match.w.tun.overtime + 1;
  try {
    while (match.s.winner < 0 && match.s.tick < lastPossibleTick) {
      match.tick(mash);
      if (match.s.tick % CHECK_EVERY === 0) {
        assert.equal(firstNonInteger(match.s), null, `not an integer at tick ${match.s.tick}`);
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} failed at tick ${match.s.tick}: ${reason}`, { cause: error });
  }
  assert.equal(firstNonInteger(match.s), null, `${label}: final state`);
  assert.ok(match.s.winner >= 0, `${label} is stuck: no winner by tick ${match.s.tick}`);
  return match;
}

const coverage = `${MAP_IDS.length} maps, sizes ${SIZES.join(',')}`;
const title = `fuzz: ${MATCHES} random-input matches on ${coverage}, end cleanly`;
test(title, () => {
  const winsBy: Record<string, number> = {};
  for (let index = 0; index < MATCHES; index++) {
    const match = fuzzOne(index);
    winsBy[match.s.winBy] = (winsBy[match.s.winBy] ?? 0) + 1;
    // a sample of the logs must replay to the same hashes: random input is still deterministic input
    if (index % VERIFY_EVERY === 0) {
      const verified = verify(match.ndjson());
      assert.ok(verified.ok, `match ${index}: replay mismatch at tick ${verified.mismatchAt}`);
    }
  }
  console.log(`fuzz: ${MATCHES} matches, wins by ${JSON.stringify(winsBy)}`);
});
