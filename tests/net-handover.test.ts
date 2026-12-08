// A handover ('hand') that reaches a screen late: RollbackSession must roll back to it while it still can, and flag a
// desync (never throw, never write a log that does not replay) once the tick is already confirmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup } from '../src/net/match';
import { RollbackSession } from '../src/net/rollback';
import { verify } from '../src/net/replay';
import { HANDOVER_MARGIN } from '../src/net/protocol';
import { B } from '../src/sim/sim';

/** one screen with a local player and bots (nothing gates it), 200 frames in; then a bot slot is handed to a remote player at `at` */
function lateHand(at: number, opts: { handoverMargin?: number } = {}) {
  const header = Match.create(7, lineup(7, 3, [{ team: 0, role: 'glimmer' }])).header;
  const me = header.slots.findIndex((s) => s.kind === 'human');
  const slot = header.slots.findIndex((s) => s.kind === 'bot' && s.role === 'glimmer');
  const hashes: number[] = [];
  const sess = new RollbackSession(header, [me], { delay: 0, send: () => {}, ...opts });
  sess.onHash = (t) => hashes.push(t);
  let told = 0;
  sess.onDesync = () => told++;
  for (let i = 0; i < 200; i++) sess.tick(() => 0);
  const before = sess.stats.confirmed;
  sess.schedule(slot, true, at, false, 'Alice');
  sess.receive({ s: slot, f: at, b: new Array(400).fill(B.R) });
  for (let i = 0; i < 150; i++) sess.tick(() => 0);
  return { sess, before, told, hashes };
}

test('ticks no remote human gates stay unconfirmed for the handover margin', () => {
  const { before, hashes } = lateHand(195);
  assert.equal(before, 200 - HANDOVER_MARGIN);
  assert.deepEqual(hashes.slice(0, 2), [60, 120]);
});

test('a handover inside the margin is rolled back to: no desync, and the log replays', () => {
  const { sess, told } = lateHand(195);
  assert.equal(sess.desynced, null);
  assert.equal(told, 0);
  assert.equal(sess.s.tick, 350);
  assert.ok(sess.stats.confirmed >= 300, `confirmed ${sess.stats.confirmed}`);
  const log = sess.ndjson();
  assert.ok(log.includes('"kind":"takeover"'));
  const v = verify(log);
  assert.ok(v.ok && v.checked >= 4, JSON.stringify(v));
});

test('a handover for an already confirmed tick is a desync, not an exception', () => {
  const { sess, told } = lateHand(100);
  assert.equal(sess.desynced?.tick, 100);
  assert.equal(told, 1);
  assert.equal(sess.s.tick, 350, 'the match plays on');
  const log = sess.ndjson();
  assert.ok(log.includes('"kind":"desync"'));
  // what it logged is still one consistent match (it just is not the room's)
  const v = verify(log);
  assert.ok(v.ok, JSON.stringify(v));
});

test('a rollback past the kept snapshots is a desync, not an exception', () => {
  const { sess, told } = lateHand(100, { handoverMargin: 0 });
  assert.ok(sess.desynced);
  assert.equal(told, 1);
  assert.equal(sess.s.tick, 350);
});

test('a player name never reaches the log, and input bits the relay drops are dropped by the sender', () => {
  const { sess } = lateHand(195);
  assert.ok(!sess.ndjson().includes('Alice'));
  const header = Match.create(8, lineup(8, 2, [{ team: 0, role: 'glimmer' }])).header;
  const me = header.slots.findIndex((s) => s.kind === 'human');
  const sent: number[] = [];
  const s2 = new RollbackSession(header, [me], {
    delay: 0,
    send: (m) => {
      if (m.t === 'in') sent.push(...m.b);
    },
  });
  for (let i = 0; i < 130; i++) s2.tick(() => B.R | (1 << 20));
  assert.ok(sent.length > 100 && sent.every((b) => b === 0 || b === B.R), 'sent a bit outside ALL_BITS');
  assert.equal(s2.s.players[me].prev, B.R);
  assert.ok(verify(s2.ndjson()).ok);
});

test('net diagnostics lines stay out of the shared log and do not disturb a replay', () => {
  const header = Match.create(9, lineup(9, 2, [{ team: 0, role: 'glimmer' }])).header;
  const me = header.slots.findIndex((s) => s.kind === 'human');
  const sess = new RollbackSession(header, [me], { delay: 0, send: () => {} });
  for (let i = 0; i < 1300; i++) sess.tick(() => 0);
  assert.ok(sess.net.length >= 2 && sess.net[0].tick === 600);
  assert.ok(!sess.ndjson().includes('"t":"net"'));
  const full = sess.ndjson({ net: true });
  assert.ok(full.includes('"t":"net"'));
  assert.deepEqual({ ...verify(full) }, { ...verify(sess.ndjson()) });
  assert.ok(verify(full).ok);
});
