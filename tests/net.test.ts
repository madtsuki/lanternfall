// Rollback stress (AGENTS.md §8): peers exchange inputs with random 0-8 frame latency and jitter.
// Their logs must be identical and must replay to the same hashes as a clean run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup } from '../src/net/match';
import { RollbackSession } from '../src/net/rollback';
import { verify } from '../src/net/replay';
import { DEFAULT_DELAY, MAX_DELAY, inputDelayFor, type C2S } from '../src/net/protocol';
import { B } from '../src/sim/sim';

function rand(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a human-ish fuzzer: holds a random mask for a random while */
function fuzzer(seed: number) {
  const r = rand(seed);
  let m = 0,
    left = 0;
  return () => {
    if (--left <= 0) {
      m = (Math.floor(r() * 64) & ~3) | [0, 1, 2][Math.floor(r() * 3)];
      left = 4 + Math.floor(r() * 30);
    }
    return m;
  };
}

function runPair(
  seed: number,
  maxLag: number,
  jitter: boolean,
  frames = 60 * 60 * 3,
  delays?: [number, number],
) {
  const header = Match.create(
    seed,
    lineup(seed, 3, [
      { team: 0, role: 'glimmer' },
      { team: 1, role: 'matriarch' },
      { team: 1, role: 'glimmer' },
    ]),
  ).header;
  const humans = header.slots.flatMap((s, i) => (s.kind === 'human' ? [i] : []));
  const r = rand(seed * 3 + 1);
  type Pkt = { at: number; to: number; m: C2S };
  const wire: Pkt[] = [];
  let now = 0;
  const lagOf = () => (jitter ? Math.floor(r() * (maxLag + 1)) : maxLag);
  // peer A owns the first human, peer B the other two (a couch pair)
  const own = [[humans[0]], humans.slice(1)];
  const peers = own.map(
    (mine, p) =>
      new RollbackSession(header, mine, {
        ...(delays ? { delay: delays[p] } : {}),
        send: (m) => {
          if (m.t === 'in') wire.push({ at: now + lagOf(), to: 1 - p, m });
        },
      }),
  );
  const pads = humans.map((h) => fuzzer(seed + h * 101));
  const padOf = new Map(humans.map((h, i) => [h, pads[i]]));
  for (now = 0; now < frames; now++) {
    // deliver in send order per direction once due (TCP-like: no reordering past an earlier packet)
    for (const to of [0, 1]) {
      while (true) {
        const i = wire.findIndex((p) => p.to === to);
        if (i < 0 || wire[i].at > now) break;
        const [p] = wire.splice(i, 1);
        if (p.m.t === 'in') peers[to].receive(p.m);
      }
    }
    for (const p of peers) p.tick((slot) => padOf.get(slot)!());
    if (peers.every((p) => p.ended)) break;
  }
  return peers;
}

for (const [seed, lag, jitter] of [
  [21, 0, false],
  [22, 3, false],
  [23, 8, true],
  [24, 5, true],
] as const) {
  test(`rollback peers agree (seed ${seed}, lag ${jitter ? '0-' : ''}${lag})`, () => {
    const [a, b] = runPair(seed, lag, jitter);
    assert.ok(a.stats.confirmed > 600, `confirmed only ${a.stats.confirmed} ticks`);
    const la = a.ndjson(),
      lb = b.ndjson();
    assert.equal(la, lb, 'peer logs differ');
    const v = verify(la);
    assert.ok(v.ok, `replay mismatch at ${v.mismatchAt}`);
    if (lag > 0) assert.ok(a.stats.rollbacks + b.stats.rollbacks > 0, 'expected some rollbacks');
    assert.ok(
      a.stats.maxDepth <= a.maxRollback + 1 && b.stats.maxDepth <= b.maxRollback + 1,
      `rollback too deep: ${a.stats.maxDepth}/${b.stats.maxDepth}`,
    );
  });
}

test('an 8-frame rollback stays inside the 4 ms budget', () => {
  const seed = 26;
  const header = Match.create(
    seed,
    lineup(seed, 5, [
      { team: 0, role: 'glimmer' },
      { team: 1, role: 'glimmer' },
    ]),
  ).header;
  const [me, them] = header.slots.flatMap((s, i) => (s.kind === 'human' ? [i] : []));
  const times: number[] = [];
  for (let round = 0; round < 15; round++) {
    const sess = new RollbackSession(header, [me], { delay: 0, send: () => {} });
    for (let i = 0; i < 60 * 20; i++) {
      sess.receive({ s: them, f: sess.s.tick + 1, b: [0] });
      sess.tick(() => B.R);
    }
    for (let i = 0; i < 8; i++) sess.tick(() => B.R); // predict 8 frames of 'idle'
    const f = sess.s.tick - 7;
    sess.receive({ s: them, f, b: new Array(8).fill(B.L | B.JUMP) }); // they were actually running left
    const t0 = performance.now();
    sess.tick(() => B.R);
    times.push(performance.now() - t0);
    assert.ok(sess.stats.maxDepth >= 7, `depth ${sess.stats.maxDepth}`);
  }
  times.sort((x, y) => x - y);
  const median = times[times.length >> 1];
  assert.ok(median < 4, `8-frame rollback took ${median.toFixed(2)} ms (median)`);
});

// The relay gives each display its own input delay, from its ping. An input names the tick it is for, so displays
// with different delays must still write the same log.
for (const [seed, lag, delays] of [
  [31, 3, [0, 3]],
  [32, 2, [1, 2]],
  [33, 5, [3, 1]],
] as const) {
  test(`peers with different input delays agree (seed ${seed}, lag ${lag}, delays ${delays.join('/')})`, () => {
    const [a, b] = runPair(seed, lag, false, 60 * 60 * 3, [...delays]);
    assert.ok(a.stats.confirmed > 600, `confirmed only ${a.stats.confirmed} ticks`);
    const la = a.ndjson();
    assert.equal(la, b.ndjson(), 'peer logs differ');
    const v = verify(la);
    assert.ok(v.ok, `replay mismatch at ${v.mismatchAt}`);
  });
}

test('more input delay means shallower rollbacks at the same lag', () => {
  const depth = (delay: number) => {
    const [a, b] = runPair(41, 5, false, 60 * 60, [delay, delay]);
    return Math.max(a.stats.maxDepth, b.stats.maxDepth);
  };
  assert.ok(depth(3) < depth(1), `depth ${depth(3)} at delay 3, ${depth(1)} at delay 1`);
});

test('input delay follows the one-way lag: 1 tick when close, 3 at most, the default when unmeasured', () => {
  assert.equal(inputDelayFor(0), 1);
  assert.equal(inputDelayFor(33), 1);
  assert.equal(inputDelayFor(34), 2);
  assert.equal(inputDelayFor(66), 2);
  assert.equal(inputDelayFor(67), MAX_DELAY);
  assert.equal(inputDelayFor(900), MAX_DELAY);
  for (const unknown of [null, NaN, -1, Infinity]) assert.equal(inputDelayFor(unknown), DEFAULT_DELAY);
});
