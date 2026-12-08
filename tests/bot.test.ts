// Bot behaviour checks that are about intent, not balance (balance lives in tools/bot-eval.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup } from '../src/net/match';
import { B } from '../src/sim/sim';
import { MAPS, fp } from '../src/sim/world';

/**
 * Mid-match, a human Glimmer waits with a seed beside a kiln the other team owns and pings once.
 * Returns 'claimed' if the Matriarch bot flips the kiln within 8 s, 'died' if the caller was taken out first.
 */
function pingAtKiln(seed: number, map: string, kilnIdx: number): 'claimed' | 'died' | 'ignored' {
  const m = Match.create(seed, lineup(seed, 4, [{ team: 0, role: 'glimmer' }]), 'node', map);
  const me = m.s.players.find((p) => p.team === 0 && p.form === 'glimmer' && !m.bots[p.slot])!;
  for (let t = 0; t < 60 * (8 + seed); t++) m.tick(() => 0);
  const k = m.s.kilns[kilnIdx];
  if (k.owner === 0) k.owner = 1;
  for (let t = 0; t < 8 * 60; t++) {
    if (!me.alive) return 'died';
    me.x = k.x + fp(40);
    me.y = k.y;
    me.vx = 0;
    me.vy = 0;
    me.carrying = true;
    m.tick((slot) => (slot === me.slot && t === 0 ? B.PING : 0));
    if (k.owner === 0) return 'claimed';
  }
  return 'ignored';
}

test('a Matriarch bot answering a ping from beside an unowned kiln claims the kiln', () => {
  const r = { claimed: 0, died: 0, ignored: 0 };
  for (const map of Object.keys(MAPS))
    for (let i = 0; i < 3; i++) for (const seed of [1, 2, 3, 4]) r[pingAtKiln(seed, map, i)]++;
  assert.ok(
    r.claimed >= 10 && r.ignored <= r.claimed / 10,
    `claimed ${r.claimed}, ignored ${r.ignored}, caller died ${r.died}`,
  );
});
