import test from 'node:test';
import assert from 'node:assert';
import { runHeadless } from '../src/net/match';
import { awards, playerStats } from '../src/client/awards';

test('end-of-match awards come from the log: MVP on the winning team, one award per player, stats add up', () => {
  for (const [seed, size, map] of [
    [3, 4, 'night_garden'],
    [8, 2, 'rootfall'],
    [21, 5, 'toadstool_ring'],
  ] as const) {
    const m = runHeadless(seed, size, undefined, undefined, map);
    const win = m.s.winner;
    const list = awards(m.log, m.header.slots, win);
    assert.ok(list.length >= 1, 'at least an MVP');
    assert.strictEqual(list[0].id, 'mvp');
    assert.strictEqual(list[0].title, 'MVP', 'titles come from data/strings/en.json');
    assert.strictEqual(m.header.slots[list[0].slot].team, win, 'MVP is on the winning team');
    assert.strictEqual(new Set(list.map((a) => a.slot)).size, list.length, 'nobody gets two awards');
    const st = playerStats(m.log, m.header.slots);
    const deposits = m.log.filter(
      (l) => l.t === 'ev' && (l as Record<string, unknown>).e === 'deposit',
    ).length;
    assert.strictEqual(
      st.reduce((a, s) => a + s.deposits, 0),
      deposits,
    );
    const lit = m.log.filter((l) => l.t === 'ev' && (l as Record<string, unknown>).e === 'stone_lit');
    assert.ok(
      lit.every((l) => ((l as Record<string, unknown>).slots as number[]).length > 0),
      'every lit stone names who lit it',
    );
  }
});
