// End to end over real WebSockets: two browsers' worth of clients play through the relay.
// The relay's canonical log, both clients' logs and a clean replay must all agree.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../src/net/replay';
import type { LogLine } from '../src/net/match';
import { B } from '../src/sim/bits';

const dir = mkdtempSync(join(tmpdir(), 'lanternfall-relay-'));
process.env.LOG_DIR = dir;
const { startRelay } = await import('../apps/server/relay');
const { NetClient, uploadLog } = await import('../src/net/online');
const relay = await startRelay(0);
after(() => relay.close());

const until = async (f: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
function fuzzer(seed: number) { let a = seed, m = 0, left = 0; const r = () => ((a = (Math.imul(a, 1103515245) + 12345) >>> 0) / 4294967296); return () => { if (--left <= 0) { m = Math.floor(r() * 64) & ~3 | [0, 1, 2][Math.floor(r() * 3)]; left = 4 + Math.floor(r() * 30); } return m; }; }
const upTo = (text: string, tick: number) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine).filter((l) => l.t !== 'marker' && (l.t === 'header' || l.tick <= tick)).map((l) => JSON.stringify(l)).join('\n');

test('two clients play through the relay and every log agrees', async () => {
  const url = `ws://127.0.0.1:${relay.port}/ws`;
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => a.room!.players.length === 2 && !!b.room);
  a.claim(0); b.claim(2);
  await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  assert.deepEqual(a.mine, [0]); assert.deepEqual(b.mine, [2]);
  const pa = fuzzer(1), pb = fuzzer(2);
  const FRAMES = 60 * 40;
  for (let f = 0; f < FRAMES && !(a.session!.ended && b.session!.ended); f++) {
    a.session!.tick(() => pa()); b.session!.tick(() => pb());
    if (f === 900) b.report('beetle looked stuck');
    await new Promise((r) => setImmediate(r));
  }
  // let the last inputs land, then leave so the relay writes its log
  await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 20; i++) { a.session!.tick(() => 0); b.session!.tick(() => 0); await new Promise((r) => setTimeout(r, 5)); }
  const la = a.session!.ndjson(), lb = b.session!.ndjson();
  a.close(); b.close();
  await until(() => readdirSync(join(dir, 'matches')).length > 0);
  const server = readFileSync(join(dir, 'matches', readdirSync(join(dir, 'matches'))[0]), 'utf8');

  assert.ok(a.session!.stats.confirmed > 1000, `only ${a.session!.stats.confirmed} ticks confirmed`);
  const tick = Math.min(a.session!.stats.confirmed, b.session!.stats.confirmed);
  assert.equal(upTo(la, tick), upTo(lb, tick), 'client logs differ');
  assert.equal(upTo(server, tick), upTo(la, tick), 'relay log differs from the clients');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  // the report button wrote a marker and an immediate report file
  assert.ok(server.includes('beetle looked stuck'));
  assert.equal(readdirSync(join(dir, 'reports')).length, 1);
  // opt-in upload
  const id = await uploadLog(`http://127.0.0.1:${relay.port}`, la);
  assert.ok(id && readdirSync(join(dir, 'uploads')).includes(`${id}.ndjson`));
});

test('a player who leaves mid-match never stalls the others', async () => {
  const url = `ws://127.0.0.1:${relay.port}/ws`;
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 2); await until(() => !!a.room);
  b.join(a.room!.code, 'Bo'); await until(() => a.room!.players.length === 2);
  a.claim(1); b.claim(3); await until(() => a.room!.slots[3].owner === 'Bo' && a.room!.slots[1].mine === true);
  a.start(); await until(() => !!a.session && !!b.session);
  let dropped = -1; a.onDrop = (slot) => { dropped = slot; };
  for (let f = 0; f < 300; f++) { a.session!.tick(() => 0); b.session!.tick(() => 0); await new Promise((r) => setImmediate(r)); }
  b.close();
  await until(() => dropped === 3);
  const before = a.session!.stats.confirmed;
  for (let f = 0; f < 600; f++) { a.session!.tick(() => 0); await new Promise((r) => setImmediate(r)); }
  assert.ok(a.session!.stats.confirmed > before + 500, `stalled at ${a.session!.stats.confirmed}`);
  a.close();
});

test('party: phones drive a match on the screen, and can take over or hand back a bot mid-match', async () => {
  const url = `ws://127.0.0.1:${relay.port}/ws`;
  const { Match, lineup } = await import('../src/net/match');
  const tv = new NetClient(url), p1 = new NetClient(url), p2 = new NetClient(url);
  tv.screen(2); await until(() => !!tv.room?.party);
  const code = tv.room!.code;
  p1.join(code, 'Ada'); p2.join(code, 'Bo');
  await until(() => tv.room!.players.length === 2);
  assert.ok(!tv.room!.players.includes('Screen'), 'the screen is not a player');
  // the screen can't claim; a phone can start
  tv.claim(0); p1.claim(1);
  await until(() => tv.room!.slots[1].owner === 'Ada');
  assert.equal(tv.room!.slots[0].owner, undefined);
  let go = 0; tv.onGo = () => { go++; };
  p1.start(); await until(() => go === 1 && !!p1.room?.playing);
  // the screen runs the match; phones' buttons arrive as masks for their slot
  const seed = 7, slots = lineup(seed, 2, [], ['silver', 'silver']);
  slots[1] = { ...slots[1], kind: 'human', device: 'pad' };
  const m = Match.create(seed, slots);
  const held = new Map<number, number>();
  tv.onPad = (s, b) => { held.set(s, b); };
  let fb: unknown = null; p1.onFb = (d) => { fb = d; };
  p1.pad(B.R | B.JUMP);
  await until(() => held.get(1) === (B.R | B.JUMP));
  for (let i = 0; i < 300; i++) m.tick((s) => held.get(s) ?? 0);
  tv.fb(1, { team: 0, form: 'glimmer', alive: true, carrying: false, riding: false }, 50);
  await until(() => !!fb);
  // a second phone joins mid-match and takes over a bot; then the first phone leaves and its bot comes back
  p2.claim(3); await until(() => tv.room!.slots[3].owner === 'Bo');
  m.setHuman(3, true, 'Bo');
  for (let i = 0; i < 300; i++) m.tick((s) => (s === 3 ? B.L : held.get(s) ?? 0));
  p1.close(); await until(() => !tv.room!.slots[1].owner);
  m.setHuman(1, false);
  while (m.s.winner < 0 && m.s.tick < 60 * 60 * 8) m.tick((s) => (s === 3 ? B.L : 0));
  const r = verify(m.ndjson());
  assert.ok(r.ok, `party log with takeovers does not replay (mismatch at ${r.mismatchAt})`);
  assert.ok(m.ndjson().includes('"kind":"takeover"') && m.ndjson().includes('"kind":"release"'));
  // back to the lobby; closing the screen closes the room for the phones
  tv.over(); await until(() => p2.room?.playing === false);
  let closedMsg = ''; p2.onError = (msg) => { closedMsg = msg; };
  tv.close(); await until(() => closedMsg.includes('closed the room'));
  p2.close();
});
