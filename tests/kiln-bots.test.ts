// Matriarch bots and kilns: a claim is worth flying for only when someone will use the kiln (or it is on her own
// half). Two bot Matriarchs used to trade the same kilns all match (2v2: ~50 claims for ~3 upgrades).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup } from '../src/net/match';
import { wdx } from '../src/sim/world';

/** ticks a team's Matriarch bot spends with a claim goal on a kiln of the given half, over `ticks` of a bot match */
function claimTicks(seed: number, map: string, ticks: number) {
  const m = Match.create(seed, lineup(seed, 2), 'node', map);
  const out = { enemyHalf: 0, ownHalf: 0 };
  for (let t = 0; t < ticks; t++) {
    m.tick();
    for (const q of m.s.players) {
      const b = m.bots[q.slot];
      if (!b || q.form !== 'matriarch' || !q.alive || !b.intent.startsWith('claim:')) continue;
      const k = m.s.kilns[Number(b.intent.slice(6))];
      const own = m.w.hearths[q.team],
        their = m.w.hearths[1 - q.team];
      if (Math.abs(wdx(k.x, own.x)) < Math.abs(wdx(k.x, their.x))) out.ownHalf++;
      else out.enemyHalf++;
    }
  }
  return out;
}

test('bot Matriarchs keep their own half lit and seldom fly over to flip the other half', () => {
  let own = 0,
    enemy = 0;
  for (const map of ['night_garden', 'hollow_oak', 'toadstool_ring'])
    for (const seed of [1, 2]) {
      const r = claimTicks(seed, map, 60 * 60);
      own += r.ownHalf;
      enemy += r.enemyHalf;
    }
  assert.ok(own > 0, 'never claimed a kiln on her own half');
  assert.ok(enemy < own * 0.5, `claims on the enemy half ${enemy} vs own half ${own}`);
});
