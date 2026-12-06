// End to end over real WebSockets: displays and phones play through the relay.
// The relay's canonical log, every display's log and a clean replay must all agree.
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
const url = `ws://127.0.0.1:${relay.port}/ws`;

const until = async (f: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
const yieldNow = () => new Promise((r) => setImmediate(r));
function fuzzer(seed: number) { let a = seed, m = 0, left = 0; const r = () => ((a = (Math.imul(a, 1103515245) + 12345) >>> 0) / 4294967296); return () => { if (--left <= 0) { m = Math.floor(r() * 64) & ~3 | [0, 1, 2][Math.floor(r() * 3)]; left = 4 + Math.floor(r() * 30); } return m; }; }
const lines = (text: string) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine);
const upTo = (text: string, tick: number) => lines(text).filter((l) => (l.t !== 'marker' || l.kind === 'takeover' || l.kind === 'release') && (l.t === 'header' || l.tick <= tick)).map((l) => JSON.stringify(l)).join('\n');
const newestMatchLog = (n: number) => { const f = readdirSync(join(dir, 'matches')).sort(); assert.ok(f.length >= n, `expected ${n} saved matches, found ${f.length}`); return readFileSync(join(dir, 'matches', f[n - 1]), 'utf8'); };

test('two displays, one player each: every log agrees', async () => {
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => a.room!.displays.length === 2 && !!b.room);
  a.claim(0); b.claim(2);
  await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  assert.deepEqual(a.session!.local, [0]); assert.deepEqual(b.session!.local, [2]);
  const pa = fuzzer(1), pb = fuzzer(2);
  for (let f = 0; f < 60 * 40 && !(a.session!.ended && b.session!.ended); f++) {
    a.session!.tick(() => pa()); b.session!.tick(() => pb());
    if (f === 900) b.report('beetle looked stuck', 2);
    await yieldNow();
  }
  await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 20; i++) { a.session!.tick(() => 0); b.session!.tick(() => 0); await new Promise((r) => setTimeout(r, 5)); }
  const la = a.session!.ndjson(), lb = b.session!.ndjson();
  a.close(); b.close();
  await until(() => readdirSync(join(dir, 'matches')).length >= 1);
  const server = newestMatchLog(1);

  assert.ok(a.session!.stats.confirmed > 1000, `only ${a.session!.stats.confirmed} ticks confirmed`);
  const tick = Math.min(a.session!.stats.confirmed, b.session!.stats.confirmed);
  assert.equal(upTo(la, tick), upTo(lb, tick), 'display logs differ');
  assert.equal(upTo(server, tick), upTo(la, tick), 'relay log differs from the displays');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  assert.ok(server.includes('beetle looked stuck'));
  assert.equal(readdirSync(join(dir, 'reports')).length, 1);
  const id = await uploadLog(`http://127.0.0.1:${relay.port}`, la);
  assert.ok(id && readdirSync(join(dir, 'uploads')).includes(`${id}.ndjson`));
});

test('a display that leaves mid-match never stalls the others: its bot takes over', async () => {
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 2); await until(() => !!a.room);
  b.join(a.room!.code, 'Bo'); await until(() => a.room!.displays.length === 2);
  a.claim(1); b.claim(3); await until(() => a.room!.slots[3].owner === 'Bo' && a.room!.slots[1].mine === true);
  a.start(); await until(() => !!a.session && !!b.session);
  let dropped = -1; a.onDrop = (slot) => { dropped = slot; };
  for (let f = 0; f < 300; f++) { a.session!.tick(() => 0); b.session!.tick(() => 0); await yieldNow(); }
  b.close();
  await until(() => dropped === 3);
  const before = a.session!.stats.confirmed;
  for (let f = 0; f < 600; f++) { a.session!.tick(() => B.R); await yieldNow(); }
  assert.ok(a.session!.stats.confirmed > before + 500, `stalled at ${a.session!.stats.confirmed}`);
  assert.ok(a.session!.ndjson().includes('"kind":"release"'));
  a.close();
});

test('a TV, a laptop player and phones: phones join, take over bots and leave mid-match, and every log agrees', async () => {
  // the TV is a display with no players of its own; phones attach to it
  const tv = new NetClient(url);
  tv.create('Living room', 3); await until(() => !!tv.room);
  const code = tv.room!.code, tvId = tv.room!.me.display;
  // a laptop joins as a second display and plays on its keyboard
  const lap = new NetClient(url);
  lap.join(code, 'Cy'); await until(() => !!lap.room);
  lap.claim(3); // Dawn Matriarch
  // a phone attaches to the TV and takes a slot before the match
  const p1 = new NetClient(url);
  p1.join(code, 'Ada', 'phone', tvId); await until(() => !!p1.room);
  assert.equal(p1.room!.me.kind, 'phone'); assert.equal(p1.room!.me.display, tvId);
  p1.claim(1);
  await until(() => tv.room!.slots[1].owner === 'Ada' && tv.room!.slots[3].owner === 'Cy');
  assert.equal(tv.room!.slots[1].display, tvId); assert.equal(tv.room!.slots[1].phone, true);
  // anyone can start, a phone included
  p1.start();
  await until(() => !!tv.session && !!lap.session && !!p1.room?.playing);
  assert.deepEqual(tv.session!.local, [1]); assert.deepEqual(lap.session!.local, [3]);

  // the TV feeds its phones' buttons into the match as its own local players
  const held = new Map<number, number>(), tapped = new Map<number, number>();
  tv.onPad = (s, b) => { held.set(s, b); tapped.set(s, (tapped.get(s) ?? 0) | b); };
  const tvLocal = (s: number) => { const b = (held.get(s) ?? 0) | (tapped.get(s) ?? 0); tapped.set(s, 0); return b; };
  let fb: unknown = null; p1.onFb = (d) => { fb = d; };
  const lapIn = fuzzer(5);
  const run = async (frames: number) => { for (let f = 0; f < frames; f++) { tv.session!.tick(tvLocal); lap.session!.tick(() => lapIn()); await yieldNow(); } };

  p1.pad(B.R | B.JUMP);
  await until(() => held.get(1) === (B.R | B.JUMP));
  await run(240);
  tv.fb(1, { team: 0, form: 'glimmer', alive: true, carrying: false, riding: false }, 50);
  await until(() => !!fb);

  // a second phone joins mid-match (no display chosen: it attaches to the host, the TV) and takes over a bot
  const p2 = new NetClient(url);
  p2.join(code, 'Bo', 'phone'); await until(() => !!p2.room);
  p2.claim(4); await until(() => tv.room!.slots[4].owner === 'Bo');
  p2.pad(B.L);
  await run(240);
  assert.ok(tv.session!.local.includes(4), 'the TV runs the phone that just took over');
  // the laptop player also moves to a bot's slot mid-match
  lap.claim(5); await until(() => tv.room!.slots[5].owner === 'Cy' && !tv.room!.slots[3].owner);
  await run(240);
  // the first phone leaves: its bot comes back
  p1.close(); await until(() => !tv.room!.slots[1].owner);
  while (!(tv.session!.ended && lap.session!.ended)) { await run(120); if (tv.session!.s.tick > 60 * 60 * 9) break; }
  await new Promise((r) => setTimeout(r, 100));
  const lt = tv.session!.ndjson(), ll = lap.session!.ndjson();
  await until(() => readdirSync(join(dir, 'matches')).length >= 3);
  const server = newestMatchLog(3);
  p2.close(); lap.close(); tv.close();

  const tick = Math.min(tv.session!.stats.confirmed, lap.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(lt, tick), upTo(ll, tick), 'TV and laptop logs differ');
  assert.equal(upTo(server, tick), upTo(lt, tick), 'relay log differs from the displays');
  const v = verify(server);
  assert.ok(v.ok, `relay log does not replay (mismatch at ${v.mismatchAt})`);
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  const kinds = lines(server).filter((l) => l.t === 'marker').map((l) => `${(l as { kind: string }).kind}:${(l as { slot: number }).slot}`);
  for (const k of ['takeover:4', 'takeover:5', 'release:3', 'release:1']) assert.ok(kinds.includes(k), `missing ${k} in ${kinds}`);
});

test('closing the last display closes the room for its phones', async () => {
  const tv = new NetClient(url);
  tv.create('TV', 2); await until(() => !!tv.room);
  const p = new NetClient(url);
  let msg = ''; p.onError = (m) => { msg = m; };
  p.join(tv.room!.code, 'Ada', 'phone'); await until(() => !!p.room);
  tv.close(); await until(() => msg.includes('room closed'));
  p.close();
});

test('a screen joins mid-match: it replays the match so far, takes over a bot, and every log agrees', async () => {
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 2); await until(() => !!a.room);
  const code = a.room!.code;
  b.join(code, 'Bo'); await until(() => a.room!.displays.length === 2);
  a.claim(0); b.claim(2); await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start(); await until(() => !!a.session && !!b.session);
  const pa = fuzzer(11), pb = fuzzer(12), pc = fuzzer(13);
  const c = new NetClient(url);
  let late = false; c.onStart = (_s, _m, l) => { late = l; };
  const run = async (frames: number) => {
    for (let f = 0; f < frames; f++) {
      a.session!.tick(() => pa()); b.session!.tick(() => pb());
      if (c.session) { c.session.tick(() => pc()); for (let k = 0; k < 64 && c.session.behind() > 0; k++) c.session.tick(() => pc()); }
      await yieldNow();
    }
  };
  await run(900);
  const before = readdirSync(join(dir, 'matches')).length;
  c.join(code, 'Cy'); await until(() => !!c.session);
  assert.ok(late, 'the late screen was not told it joined mid-match');
  assert.deepEqual(c.session!.local, []);
  await run(120);
  // behind() also counts wall-clock time since joining, so a slow runner can slip a tick between the last frame and
  // this check: do the catch-up a frame would do, then check nothing is left
  for (let k = 0; k < 64 && c.session!.behind() > 0; k++) c.session!.tick(() => pc());
  assert.ok(c.session!.s.tick > 900, `the late screen only got to tick ${c.session!.s.tick}`);
  assert.equal(c.session!.behind(), 0, 'the late screen did not catch up');
  // it seats a player on a bot's slot, mid-match
  c.claim(3); await until(() => a.room!.slots[3].owner === 'Cy');
  await run(300);
  assert.ok((c.session!.local as number[]).includes(3), 'the late screen does not run the slot it took');
  while (!(a.session!.ended && b.session!.ended && c.session!.ended)) { await run(120); if (a.session!.s.tick > 60 * 60 * 9) break; }
  await new Promise((r) => setTimeout(r, 100));
  const la = a.session!.ndjson(), lc = c.session!.ndjson();
  a.close(); b.close(); c.close();
  await until(() => readdirSync(join(dir, 'matches')).length > before);
  const server = newestMatchLog(before + 1);
  const tick = Math.min(a.session!.stats.confirmed, c.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(lc, tick), upTo(la, tick), 'the late screen\'s log differs');
  assert.equal(upTo(server, tick), upTo(la, tick), 'relay log differs from the displays');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  assert.ok(lines(server).some((l) => l.t === 'marker' && (l as { kind: string; slot: number }).kind === 'takeover' && (l as { slot: number }).slot === 3));
});

test('between matches, players can swap teams or be shuffled', async () => {
  const a = new NetClient(url), b = new NetClient(url);
  a.create('Ada', 3); await until(() => !!a.room);
  b.join(a.room!.code, 'Bo'); await until(() => !!b.room);
  a.claim(0); b.claim(4); await until(() => a.room!.slots[4].owner === 'Bo' && a.room!.slots[0].owner === 'Ada');
  b.arrange('swap'); // anyone can, like starting
  await until(() => a.room!.slots[3].owner === 'Ada' && a.room!.slots[1].owner === 'Bo');
  assert.equal(a.room!.slots[3].role, 'matriarch'); assert.equal(a.room!.slots[1].role, 'glimmer');
  assert.ok(a.room!.slots[3].mine && b.room!.slots[1].mine);
  a.arrange('shuffle');
  await until(() => a.room!.slots.filter((s) => s.owner).length === 2 && a.room!.slots.findIndex((s) => s.mine) >= 0);
  assert.deepEqual(a.room!.slots.flatMap((s) => s.owner ? [s.owner] : []).sort(), ['Ada', 'Bo']);
  a.close(); b.close();
});
