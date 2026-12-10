// End to end over real WebSockets: displays and phones play through the relay.
// The relay's canonical log, every display's log and a clean replay must all agree.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../src/net/replay';
import type { LogLine } from '../src/net/match';
import { B } from '../src/sim/bits';

const dir = mkdtempSync(join(tmpdir(), 'lanternfall-relay-'));
process.env.LOG_DIR = dir;
// the tests run matches as fast as the machine goes, far past what a real screen sends in a second
process.env.MSG_RATE = '1000000';
// a small built site to serve, with a file next to it that must never be served
const site = join(dir, 'site');
mkdirSync(site);
writeFileSync(join(site, 'index.html'), '<!doctype html><title>game</title>');
writeFileSync(join(dir, 'secret.txt'), 'TOP-SECRET');
process.env.STATIC_DIR = site;
const { startRelay } = await import('../apps/server/relay');
const { NetClient, uploadLog } = await import('../src/net/online');
const relay = await startRelay(0);
after(() => relay.close());
const url = `ws://127.0.0.1:${relay.port}/ws`;

const until = async (f: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const yieldNow = () => new Promise((r) => setImmediate(r));
// fuzzed masks include aim bits: the relay must pass every bit, or its copy of the match drifts from the screens'
function fuzzer(seed: number) {
  let a = seed,
    m = 0,
    left = 0;
  const r = () => (a = (Math.imul(a, 1103515245) + 12345) >>> 0) / 4294967296;
  return () => {
    if (--left <= 0) {
      m =
        (Math.floor(r() * 64) & ~3) |
        [0, 1, 2][Math.floor(r() * 3)] |
        [0, 0, B.AL, B.AR, B.AU, B.AD][Math.floor(r() * 6)];
      left = 4 + Math.floor(r() * 30);
    }
    return m;
  };
}
const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogLine);
const upTo = (text: string, tick: number) =>
  lines(text)
    .filter(
      (l) =>
        (l.t !== 'marker' || l.kind === 'takeover' || l.kind === 'release') &&
        (l.t === 'header' || l.tick <= tick),
    )
    .map((l) => JSON.stringify(l))
    .join('\n');
const newestMatchLog = (n: number) => {
  const f = readdirSync(join(dir, 'matches')).sort();
  assert.ok(f.length >= n, `expected ${n} saved matches, found ${f.length}`);
  assert.ok(
    f.every((x) => x.endsWith('.ndjson.gz')),
    'logs are gzipped on disk',
  );
  return gunzipSync(readFileSync(join(dir, 'matches', f[n - 1]))).toString('utf8');
};

test('two displays, one player each: every log agrees', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => a.room!.displays.length === 2 && !!b.room);
  a.claim(0);
  b.claim(2);
  await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  assert.deepEqual(a.session!.local, [0]);
  assert.deepEqual(b.session!.local, [2]);
  const pa = fuzzer(1),
    pb = fuzzer(2);
  for (let f = 0; f < 60 * 40 && !(a.session!.ended && b.session!.ended); f++) {
    a.session!.tick(() => pa());
    b.session!.tick(() => pb());
    if (f === 900) b.report('beetle looked stuck', 2);
    await yieldNow();
  }
  await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 20; i++) {
    a.session!.tick(() => 0);
    b.session!.tick(() => 0);
    await new Promise((r) => setTimeout(r, 5));
  }
  const la = a.session!.ndjson(),
    lb = b.session!.ndjson();
  a.close();
  b.close();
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
  assert.ok(id && readdirSync(join(dir, 'uploads')).includes(`${id}.ndjson.gz`));
});

test('a display that leaves mid-match never stalls the others: its bot takes over', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => a.room!.displays.length === 2);
  a.claim(1);
  b.claim(3);
  await until(() => a.room!.slots[3].owner === 'Bo' && a.room!.slots[1].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  let dropped = -1;
  a.onDrop = (slot) => {
    dropped = slot;
  };
  for (let f = 0; f < 300; f++) {
    a.session!.tick(() => 0);
    b.session!.tick(() => 0);
    await yieldNow();
  }
  b.close();
  await until(() => dropped === 3);
  const before = a.session!.stats.confirmed;
  for (let f = 0; f < 600; f++) {
    a.session!.tick(() => B.R);
    await yieldNow();
  }
  assert.ok(a.session!.stats.confirmed > before + 500, `stalled at ${a.session!.stats.confirmed}`);
  assert.ok(a.session!.ndjson().includes('"kind":"release"'));
  a.close();
});

test('a TV, a laptop player and phones: phones join, take over bots and leave mid-match, and every log agrees', async () => {
  // the TV is a display with no players of its own; phones attach to it
  const tv = new NetClient(url);
  tv.create('Living room', 3);
  await until(() => !!tv.room);
  const code = tv.room!.code,
    tvId = tv.room!.me.display;
  // a laptop joins as a second display and plays on its keyboard
  const lap = new NetClient(url);
  lap.join(code, 'Cy');
  await until(() => !!lap.room);
  lap.claim(3); // Dawn Matriarch
  // a phone attaches to the TV and takes a slot before the match
  const p1 = new NetClient(url);
  p1.join(code, 'Ada', 'phone', tvId);
  await until(() => !!p1.room);
  assert.equal(p1.room!.me.kind, 'phone');
  assert.equal(p1.room!.me.display, tvId);
  p1.claim(1);
  await until(() => tv.room!.slots[1].owner === 'Ada' && tv.room!.slots[3].owner === 'Cy');
  assert.equal(tv.room!.slots[1].display, tvId);
  assert.equal(tv.room!.slots[1].phone, true);
  // anyone can start, a phone included
  p1.start();
  await until(() => !!tv.session && !!lap.session && !!p1.room?.playing);
  assert.deepEqual(tv.session!.local, [1]);
  assert.deepEqual(lap.session!.local, [3]);

  // the TV feeds its phones' buttons into the match as its own local players
  const held = new Map<number, number>(),
    tapped = new Map<number, number>();
  tv.onPad = (s, b) => {
    held.set(s, b);
    tapped.set(s, (tapped.get(s) ?? 0) | b);
  };
  const tvLocal = (s: number) => {
    const b = (held.get(s) ?? 0) | (tapped.get(s) ?? 0);
    tapped.set(s, 0);
    return b;
  };
  let fb: unknown = null;
  p1.onFb = (d) => {
    fb = d;
  };
  const lapIn = fuzzer(5);
  const run = async (frames: number) => {
    for (let f = 0; f < frames; f++) {
      tv.session!.tick(tvLocal);
      lap.session!.tick(() => lapIn());
      await yieldNow();
    }
  };

  p1.pad(B.R | B.JUMP);
  await until(() => held.get(1) === (B.R | B.JUMP));
  await run(240);
  tv.fb(1, { team: 0, form: 'glimmer', alive: true, carrying: false, riding: false }, 50);
  await until(() => !!fb);

  // a second phone joins mid-match (no display chosen: it attaches to the host, the TV) and takes over a bot
  const p2 = new NetClient(url);
  p2.join(code, 'Bo', 'phone');
  await until(() => !!p2.room);
  p2.claim(4);
  await until(() => tv.room!.slots[4].owner === 'Bo');
  p2.pad(B.L);
  await run(240);
  assert.ok(tv.session!.local.includes(4), 'the TV runs the phone that just took over');
  // the laptop player also moves to a bot's slot mid-match
  lap.claim(5);
  await until(() => tv.room!.slots[5].owner === 'Cy' && !tv.room!.slots[3].owner);
  await run(240);
  // the first phone leaves: its bot comes back
  p1.close();
  await until(() => !tv.room!.slots[1].owner);
  while (!(tv.session!.ended && lap.session!.ended)) {
    await run(120);
    if (tv.session!.s.tick > 60 * 60 * 9) break;
  }
  await new Promise((r) => setTimeout(r, 100));
  const lt = tv.session!.ndjson(),
    ll = lap.session!.ndjson();
  await until(() => readdirSync(join(dir, 'matches')).length >= 3);
  const server = newestMatchLog(3);
  p2.close();
  lap.close();
  tv.close();

  const tick = Math.min(tv.session!.stats.confirmed, lap.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(lt, tick), upTo(ll, tick), 'TV and laptop logs differ');
  assert.equal(upTo(server, tick), upTo(lt, tick), 'relay log differs from the displays');
  const v = verify(server);
  assert.ok(v.ok, `relay log does not replay (mismatch at ${v.mismatchAt})`);
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  const kinds = lines(server)
    .filter((l) => l.t === 'marker')
    .map((l) => `${(l as { kind: string }).kind}:${(l as { slot: number }).slot}`);
  for (const k of ['takeover:4', 'takeover:5', 'release:3', 'release:1'])
    assert.ok(kinds.includes(k), `missing ${k} in ${kinds}`);
});

test('closing the last display closes the room for its phones', async () => {
  const tv = new NetClient(url);
  tv.create('TV', 2);
  await until(() => !!tv.room);
  const p = new NetClient(url);
  let msg = '';
  p.onError = (m) => {
    msg = m;
  };
  p.join(tv.room!.code, 'Ada', 'phone');
  await until(() => !!p.room);
  tv.close();
  await until(() => msg.includes('room closed'));
  p.close();
});

test('a screen joins mid-match: it replays the match so far, takes over a bot, and every log agrees', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  const code = a.room!.code;
  b.join(code, 'Bo');
  await until(() => a.room!.displays.length === 2);
  a.claim(0);
  b.claim(2);
  await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  const pa = fuzzer(11),
    pb = fuzzer(12),
    pc = fuzzer(13);
  const c = new NetClient(url);
  let late = false;
  c.onStart = (_s, _m, l) => {
    late = l;
  };
  const run = async (frames: number) => {
    for (let f = 0; f < frames; f++) {
      a.session!.tick(() => pa());
      b.session!.tick(() => pb());
      if (c.session) {
        c.session.tick(() => pc());
        for (let k = 0; k < 64 && c.session.behind() > 0; k++) c.session.tick(() => pc());
      }
      await yieldNow();
    }
  };
  await run(900);
  const before = readdirSync(join(dir, 'matches')).length;
  c.join(code, 'Cy');
  await until(() => !!c.session);
  assert.ok(late, 'the late screen was not told it joined mid-match');
  assert.deepEqual(c.session!.local, []);
  await run(120);
  // behind() also counts wall-clock time since joining, so a slow runner can slip a tick between the last frame and
  // this check: do the catch-up a frame would do, then check nothing is left
  for (let k = 0; k < 64 && c.session!.behind() > 0; k++) c.session!.tick(() => pc());
  assert.ok(c.session!.s.tick > 900, `the late screen only got to tick ${c.session!.s.tick}`);
  assert.equal(c.session!.behind(), 0, 'the late screen did not catch up');
  // it seats a player on a bot's slot, mid-match
  c.claim(3);
  await until(() => a.room!.slots[3].owner === 'Cy');
  await run(300);
  assert.ok((c.session!.local as number[]).includes(3), 'the late screen does not run the slot it took');
  while (!(a.session!.ended && b.session!.ended && c.session!.ended)) {
    await run(120);
    if (a.session!.s.tick > 60 * 60 * 9) break;
  }
  await new Promise((r) => setTimeout(r, 100));
  const la = a.session!.ndjson(),
    lc = c.session!.ndjson();
  a.close();
  b.close();
  c.close();
  await until(() => readdirSync(join(dir, 'matches')).length > before);
  const server = newestMatchLog(before + 1);
  const tick = Math.min(a.session!.stats.confirmed, c.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(lc, tick), upTo(la, tick), "the late screen's log differs");
  assert.equal(upTo(server, tick), upTo(la, tick), 'relay log differs from the displays');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  assert.ok(
    lines(server).some(
      (l) =>
        l.t === 'marker' &&
        (l as { kind: string; slot: number }).kind === 'takeover' &&
        (l as { slot: number }).slot === 3,
    ),
  );
});

test('between matches, players can swap teams or be shuffled', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('Ada', 3);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => !!b.room);
  a.claim(0);
  b.claim(4);
  await until(() => a.room!.slots[4].owner === 'Bo' && a.room!.slots[0].owner === 'Ada');
  b.arrange('swap'); // anyone can, like starting
  await until(() => a.room!.slots[3].owner === 'Ada' && a.room!.slots[1].owner === 'Bo');
  assert.equal(a.room!.slots[3].role, 'matriarch');
  assert.equal(a.room!.slots[1].role, 'glimmer');
  assert.ok(a.room!.slots[3].mine && b.room!.slots[1].mine);
  a.arrange('shuffle');
  await until(
    () => a.room!.slots.filter((s) => s.owner).length === 2 && a.room!.slots.findIndex((s) => s.mine) >= 0,
  );
  assert.deepEqual(a.room!.slots.flatMap((s) => (s.owner ? [s.owner] : [])).sort(), ['Ada', 'Bo']);
  a.close();
  b.close();
});

test('WebRTC signaling only flows between a phone and the screen it is attached to; numbered buttons reach the screen', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('TV', 2);
  await until(() => !!a.room);
  const code = a.room!.code;
  b.join(code, 'Laptop');
  await until(() => !!b.room);
  assert.ok(a.room!.ice && a.room!.ice.length > 0, 'the room names ICE servers');
  const p = new NetClient(url);
  p.join(code, 'Ada', 'phone', a.room!.me.display);
  await until(() => !!p.room);
  p.claim(1);
  await until(() => a.room!.slots[1].owner === 'Ada');
  const pid = a.room!.slots[1].pid!;
  assert.ok(pid > 0, 'a phone slot names the phone');
  assert.equal(a.room!.slots.filter((s) => s.pid !== undefined).length, 1);

  const atA: [number, unknown][] = [],
    atB: unknown[] = [],
    atP: [number, unknown][] = [];
  a.onSig = (f, d) => atA.push([f, d]);
  b.onSig = (_f, d) => atB.push(d);
  p.onSig = (f, d) => atP.push([f, d]);
  p.sig({ sdp: { type: 'offer', sdp: 'x' } });
  await until(() => atA.length === 1);
  assert.deepEqual(atA[0], [pid, { sdp: { type: 'offer', sdp: 'x' } }]);
  b.sig({ ice: null }, pid); // another screen can't reach this phone
  a.sig({ sdp: { type: 'answer', sdp: 'y' } }, pid);
  await until(() => atP.length === 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(atP, [[0, { sdp: { type: 'answer', sdp: 'y' } }]]);
  assert.equal(atB.length, 0);

  a.claim(0);
  a.start();
  await until(() => !!a.session);
  const got: [number, number, number | undefined][] = [];
  a.onPad = (s, bb, n) => got.push([s, bb, n]);
  p.pad(B.R, 7);
  await until(() => got.length === 1);
  assert.deepEqual(got[0], [1, B.R, 7]);
  p.close();
  b.close();
  a.close();
});

test('a phone whose connection drops resumes with its key: same slot, same pid, no handover; a stale close is ignored', async () => {
  const tv = new NetClient(url);
  tv.create('TV', 2);
  await until(() => !!tv.room);
  const code = tv.room!.code,
    key = 'k'.repeat(32);
  const p = new NetClient(url);
  p.join(code, 'Ada', 'phone', undefined, key);
  await until(() => !!p.room);
  p.claim(1);
  await until(() => tv.room!.slots[1].owner === 'Ada');
  const pid = tv.room!.slots[1].pid;
  tv.start();
  await until(() => !!tv.session);
  const got: number[] = [];
  tv.onPad = (_s, b) => got.push(b);
  const hands: number[] = [];
  tv.onHand = (s) => hands.push(s);
  // the phone's socket dies without a goodbye (Wi-Fi blip): its slot is held
  (p as unknown as { ws: WebSocket }).ws.close();
  await until(() => p.closed);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(tv.room!.slots[1].owner, 'Ada', 'the slot is held while the phone is away');
  // it comes back on a new connection with the same key
  const p2 = new NetClient(url);
  p2.join(code, 'Ada', 'phone', undefined, key);
  await until(() => !!p2.room);
  assert.equal(p2.room!.slots[1].mine, true, 'it still holds its slot');
  assert.equal(tv.room!.slots[1].pid, pid, 'same pid, so its direct link still maps to the slot');
  p2.pad(B.JUMP, 1);
  await until(() => got.includes(B.JUMP));
  const sig: unknown[] = [];
  tv.onSig = (_f, d) => sig.push(d);
  p2.sig({ g: 1 });
  await until(() => sig.length === 1);
  assert.equal(hands.length, 0, 'no handover: the bot never took over');
  // someone else's key does not take the slot
  const thief = new NetClient(url);
  thief.join(code, 'Eve', 'phone', undefined, 'x'.repeat(32));
  await until(() => !!thief.room);
  assert.ok(!thief.room!.slots[1].mine, 'a different key does not take the slot');
  // a deliberate leave releases at once
  p2.close();
  await until(() => !tv.room!.slots[1].owner);
  thief.close();
  tv.close();
});

test('a screen whose connection drops resumes with its key: its phones stay, no bot takes over, every log agrees', async () => {
  // the host screen has a player of its own and a phone; a laptop plays too
  const tv = new NetClient(url),
    laptop = new NetClient(url);
  const tvKey = 's'.repeat(32);
  tv.create('TV', 2, undefined, undefined, tvKey);
  await until(() => !!tv.room);
  const code = tv.room!.code;
  laptop.join(code, 'Bo');
  const phone = new NetClient(url);
  const phoneErrors: string[] = [];
  phone.onError = (message) => phoneErrors.push(message);
  phone.join(code, 'Ada', 'phone', undefined, 'p'.repeat(32));
  await until(() => !!laptop.room && !!phone.room);
  tv.claim(0, 'Tia');
  phone.claim(1);
  laptop.claim(2);
  await until(() => !!tv.room!.slots[0].owner && !!tv.room!.slots[1].owner && !!tv.room!.slots[2].owner);
  tv.start();
  await until(() => !!tv.session && !!laptop.session);
  const tvPlayer = fuzzer(21),
    phonePlayer = fuzzer(22),
    laptopPlayer = fuzzer(23);
  const tvMask = (slot: number) => (slot === 0 ? tvPlayer() : phonePlayer());
  let screen = tv;
  const run = async (frames: number) => {
    for (let f = 0; f < frames; f++) {
      laptop.session!.tick(() => laptopPlayer());
      const session = screen.session;
      if (session && !screen.closed) {
        session.tick(tvMask);
        for (let k = 0; k < 64 && session.behind() > 0; k++) session.tick(tvMask);
      }
      await yieldNow();
    }
  };
  await run(600);
  const before = readdirSync(join(dir, 'matches')).length;
  // the screen's socket dies without a goodbye (Wi-Fi blip, a laptop dozing); it went on sending into the void
  (tv as unknown as { ws: WebSocket }).ws.close();
  for (let f = 0; f < 30; f++) tv.session!.tick(tvMask);
  await until(() => tv.closed);
  await run(60);
  assert.deepEqual(phoneErrors, [], 'the phone was not told anything went wrong');
  assert.equal(phone.room!.slots[1].mine, true, 'the phone keeps its slot');
  assert.equal(laptop.room!.displays.length, 2, "the screen's seat is held");
  // it comes back on a new connection with the same key
  const tv2 = new NetClient(url);
  let late = false;
  tv2.onStart = (_session, _mine, lateJoin) => {
    late = lateJoin;
  };
  tv2.join(code, 'TV', 'display', undefined, tvKey);
  screen = tv2;
  await until(() => !!tv2.session);
  assert.ok(late, 'the screen gets the match so far, to catch up');
  assert.equal(tv2.room!.slots[0].mine, true, "the screen's own player keeps her slot");
  assert.equal(tv2.room!.slots[1].owner, 'Ada', 'the phone still plays on it');
  assert.equal(tv2.room!.me.display, tv.room!.me.display, 'same screen');
  await run(300);
  assert.deepEqual([...tv2.session!.local].sort(), [0, 1], 'the screen sends its slots again');
  while (!(tv2.session!.ended && laptop.session!.ended)) {
    await run(120);
    if (laptop.session!.s.tick > 60 * 60 * 9) break;
  }
  await new Promise((r) => setTimeout(r, 100));
  const tvLog = tv2.session!.ndjson(),
    laptopLog = laptop.session!.ndjson();
  assert.deepEqual(phoneErrors, []);
  phone.close();
  tv2.close();
  laptop.close();
  await until(() => readdirSync(join(dir, 'matches')).length > before);
  const server = newestMatchLog(before + 1);
  const tick = Math.min(tv2.session!.stats.confirmed, laptop.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(tvLog, tick), upTo(laptopLog, tick), "the resumed screen's log differs");
  assert.equal(upTo(server, tick), upTo(laptopLog, tick), 'relay log differs from the screens');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  assert.ok(!server.includes('"kind":"release"'), 'a bot took over a slot of the screen that dropped');
});

test('a screen gone for longer than a blip is covered by bots, so the other screen plays on; it takes its slots back when it returns', async () => {
  const { SCREEN_COVER_MS } = await import('../src/net/protocol');
  const tv = new NetClient(url),
    laptop = new NetClient(url);
  const tvKey = 'c'.repeat(32);
  tv.create('TV', 2, undefined, undefined, tvKey);
  await until(() => !!tv.room);
  const code = tv.room!.code;
  laptop.join(code, 'Bo');
  await until(() => !!laptop.room);
  tv.claim(0, 'Tia');
  laptop.claim(2);
  await until(() => !!tv.room!.slots[0].owner && !!tv.room!.slots[2].owner);
  tv.start();
  await until(() => !!tv.session && !!laptop.session);
  const tvPlayer = fuzzer(31),
    laptopPlayer = fuzzer(32);
  let screen = tv;
  const run = async (frames: number) => {
    for (let f = 0; f < frames; f++) {
      laptop.session!.tick(() => laptopPlayer());
      const session = screen.session;
      if (session && !screen.closed) {
        session.tick(() => tvPlayer());
        for (let k = 0; k < 64 && session.behind() > 0; k++) session.tick(() => tvPlayer());
      }
      await yieldNow();
    }
  };
  await run(300);
  const before = readdirSync(join(dir, 'matches')).length;
  const hands: string[] = [];
  laptop.onHand = (slot, human) => hands.push(`${slot}:${human ? 'human' : 'bot'}`);
  (tv as unknown as { ws: WebSocket }).ws.close();
  await until(() => tv.closed);
  // a blip: the laptop waits for the screen's inputs, and nothing is handed over yet
  const waitingFrom = laptop.session!.stats.confirmed;
  await run(300);
  assert.ok(laptop.session!.stats.confirmed < waitingFrom + 100, 'the laptop did not wait during the blip');
  // (the length, not deepEqual with []: that narrows `hands` to an empty list for the lines below)
  assert.equal(hands.length, 0, 'a slot was handed over during the blip');
  // still gone: a bot covers its slot and the laptop plays on
  await until(() => hands.includes('0:bot'), SCREEN_COVER_MS + 3000);
  assert.equal(laptop.room!.displays.length, 2, "the screen's seat is still held");
  assert.equal(laptop.room!.slots[0].owner, 'Tia', 'its player keeps her slot');
  const coveredFrom = laptop.session!.stats.confirmed;
  await run(600);
  assert.ok(laptop.session!.stats.confirmed > coveredFrom + 400, 'the laptop stalled with a bot covering');
  // it comes back and plays its slot again
  const tv2 = new NetClient(url);
  tv2.join(code, 'TV', 'display', undefined, tvKey);
  screen = tv2;
  await until(() => !!tv2.session);
  await run(300);
  assert.ok(hands.includes('0:human'), 'the slot was not handed back');
  assert.deepEqual([...tv2.session!.local], [0], 'the screen sends its slot again');
  for (let rounds = 0; rounds < 400 && !(tv2.session!.ended && laptop.session!.ended); rounds++) {
    await run(120);
  }
  await new Promise((r) => setTimeout(r, 100));
  const tvLog = tv2.session!.ndjson(),
    laptopLog = laptop.session!.ndjson();
  tv2.close();
  laptop.close();
  await until(() => readdirSync(join(dir, 'matches')).length > before);
  const server = newestMatchLog(before + 1);
  const tick = Math.min(tv2.session!.stats.confirmed, laptop.session!.stats.confirmed);
  assert.ok(tick > 1500, `only ${tick} ticks confirmed`);
  assert.equal(upTo(tvLog, tick), upTo(laptopLog, tick), "the resumed screen's log differs");
  assert.equal(upTo(server, tick), upTo(laptopLog, tick), 'relay log differs from the screens');
  assert.ok(verify(server).ok, 'relay log does not replay');
  assert.ok(!server.includes('"desync"'), 'relay saw a desync');
  assert.ok(server.includes('"kind":"release"'), 'no bot covered the slot');
});

test('the last screen dropping does not close the room: its phones stay in it while it comes back', async () => {
  const tv = new NetClient(url);
  tv.create('TV', 2, undefined, undefined, 't'.repeat(32));
  await until(() => !!tv.room);
  const code = tv.room!.code;
  const phone = new NetClient(url);
  const phoneErrors: string[] = [];
  phone.onError = (message) => phoneErrors.push(message);
  phone.join(code, 'Ada', 'phone', undefined, 'q'.repeat(32));
  await until(() => !!phone.room);
  phone.claim(1);
  await until(() => tv.room!.slots[1].owner === 'Ada');
  (tv as unknown as { ws: WebSocket }).ws.close();
  await until(() => tv.closed);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(phoneErrors, [], 'the room stayed open');
  const tv2 = new NetClient(url);
  tv2.join(code, 'TV', 'display', undefined, 't'.repeat(32));
  await until(() => !!tv2.room);
  assert.equal(tv2.room!.displays.length, 1, 'the screen took its own seat back');
  assert.equal(tv2.room!.host, true, 'it is still the host');
  assert.equal(tv2.room!.slots[1].owner, 'Ada');
  // a deliberate leave still closes the room at once
  tv2.close();
  await until(() => phoneErrors.length === 1);
  phone.close();
});

test('PadInbox keeps only the newest button state from each phone', async () => {
  const { PadInbox } = await import('../src/net/p2p');
  const box = new PadInbox();
  assert.ok(box.accept(5, 1));
  assert.ok(box.accept(5, 3));
  assert.ok(!box.accept(5, 2), 'late arrival dropped');
  assert.ok(!box.accept(5, 3), 'duplicate dropped');
  assert.ok(box.accept(6, 1), 'phones are independent');
  assert.ok(box.accept(undefined, undefined) && box.accept(5, undefined), 'unnumbered messages pass');
});

test("a room's Advanced rules: any member sets them, the relay cleans them, and the match header carries them", async () => {
  const host = new NetClient(url);
  const guest = new NetClient(url);
  host.create('Ada', 2);
  await until(() => !!host.room);
  guest.join(host.room!.code, 'Bo');
  await until(() => !!guest.room);
  assert.equal(host.room!.tune, undefined, 'a new room starts on the shipped rules');
  // an unknown key and a value far outside its range: dropped and clamped
  guest.tune({ 'matriarch.wicks': 500, 'glimmer.run': 99, 'beetle.speed': 0.4 });
  const wanted = { 'matriarch.wicks': 12, 'beetle.speed': 0.4 };
  await until(() => !!host.room!.tune);
  assert.deepEqual(host.room!.tune, wanted);
  host.start();
  await until(() => !!host.session && !!guest.session);
  assert.deepEqual(host.session!.header.tune, wanted);
  assert.equal(host.session!.w.tuningHash, host.session!.header.tuningHash);
  assert.equal(guest.session!.w.tun.wicks, 12);
  // mid-match the rules are locked
  host.tune({});
  host.claim(0);
  await until(() => host.room!.slots[0].mine === true);
  assert.deepEqual(host.room!.tune, wanted);
  host.close();
  guest.close();
});

test('hosting again keeps the last room code if it is free, and gets a new one if it is taken', async () => {
  const a = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  const code = a.room!.code;
  a.close();
  const b = new NetClient(url);
  b.create('Ada', 2, code);
  await until(() => !!b.room);
  assert.equal(b.room!.code, code, 'the free code was not kept');
  const c = new NetClient(url);
  c.create('Bo', 2, code);
  await until(() => !!c.room);
  assert.notEqual(c.room!.code, code, 'two rooms got the same code');
  b.close();
  c.close();
});

test("a phone picks a hat: every screen sees it on the phone's slot, and bad ids are dropped", async () => {
  const tv = new NetClient(url),
    lap = new NetClient(url),
    ph = new NetClient(url);
  tv.create('TV', 2);
  await until(() => !!tv.room);
  lap.join(tv.room!.code, 'Cy');
  await until(() => !!lap.room);
  ph.join(tv.room!.code, 'Ada', 'phone');
  ph.hat('santa');
  ph.claim(1);
  await until(() => lap.room!.slots[1]?.owner === 'Ada' && lap.room!.slots[1].hat === 'santa');
  assert.equal(tv.room!.slots[1].hat, 'santa');
  ph.hat('<b>');
  await until(() => !tv.room!.slots[1].hat);
  for (const c of [tv, lap, ph]) c.close();
});

// ------------------------------------------------------------------ hostile and broken clients
type Msg = { t: string; [k: string]: unknown };
const raw = async (to = url) => {
  const ws = new WebSocket(to);
  const got: Msg[] = [];
  let closed = false;
  ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Msg);
  ws.onclose = () => {
    closed = true;
  };
  ws.onerror = () => {};
  await new Promise((r) => {
    ws.onopen = r;
  });
  return {
    ws,
    got,
    send: (m: unknown) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    last: (t: string) => got.filter((m) => m.t === t).pop(),
    count: (t: string) => got.filter((m) => m.t === t).length,
    get closed() {
      return closed;
    },
  };
};
const health = async (port = relay.port) => (await fetch(`http://127.0.0.1:${port}/healthz`)).ok;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('JSON that is not a message, and messages with fields of the wrong type, are dropped: the relay keeps serving', async () => {
  const c = await raw();
  for (const junk of ['null', '1', '"x"', '[]', 'true', '{', '{"t":5}', '{"t":null}', '{}']) c.send(junk);
  for (const m of [
    { t: 'join', room: {}, name: [], as: 7, key: {} },
    { t: 'claim', slot: {} },
    { t: 'size', size: 'big' },
    { t: 'map', map: 3 },
    { t: 'arrange', how: {} },
    { t: 'in', s: 'a', f: null, b: 'x' },
    { t: 'clk', f: '9' },
    { t: 'hash', tick: 'x', h: 4 },
    { t: 'report', tick: {}, slot: [], note: {} },
    { t: 'p', b: {} },
    { t: 'sig' },
    { t: 'fb' },
    { t: 'hat', hat: {} },
    { t: 'start' },
    { t: 'leave' },
  ])
    c.send(m);
  c.send({ t: 'create', name: { toString: 1 }, size: 'x', code: [] });
  c.send({ t: 'create', name: 'x', size: 2, code: { toUpperCase: 1 } });
  assert.ok(await health());
  c.send({ t: 'create', name: 'x', size: 2 });
  await until(() => !!c.last('room'));
  // the same again inside a room with a live match
  c.send({ t: 'claim', slot: 0 });
  c.send({ t: 'start' });
  await until(() => !!c.last('start'));
  for (const m of [
    { t: 'in', s: 0, f: 1, b: [{}, 'x', null, 1e99] },
    { t: 'in', s: -1, f: 1, b: [0] },
    { t: 'in', s: 99, f: 1, b: [0] },
    { t: 'in', s: 0, f: -5, b: [0] },
    { t: 'clk', f: 1e300 },
    { t: 'hash', tick: 60, h: {} },
    { t: 'fb', s: 'x', d: 5 },
    { t: 'fb', s: 0, d: null },
    { t: 'sig', to: {}, d: null },
    { t: 'claim', slot: 1e9, name: {} },
    { t: 'claim', slot: -1 },
    { t: 'size', size: 99 },
    { t: 'map', map: '__proto__' },
    { t: 'join', room: 'constructor' },
  ])
    c.send(m);
  c.send({ t: 'hat', hat: 'ok' });
  await until(() => c.got.some((m) => m.t === 'room' && JSON.stringify(m).includes('"hat":"ok"')));
  assert.ok(await health());
  c.ws.close();
});

test('a frame over the size limit closes that connection only', async () => {
  const c = await raw();
  c.send('x'.repeat(70 << 10));
  await until(() => c.closed);
  assert.ok(await health());
  const d = await raw();
  d.send({ t: 'create', name: 'Ada', size: 2 });
  await until(() => !!d.last('room'));
  d.ws.close();
});

test("inputs and hashes far past the relay's own sim are dropped, and one screen's wrong hash cannot end the match for the others", async () => {
  const a = await raw(),
    b = await raw();
  a.send({ t: 'create', name: 'Ada', size: 2 });
  await until(() => !!a.last('room'));
  b.send({ t: 'join', room: a.last('room')!.code, name: 'Bo' });
  await until(() => !!b.last('room'));
  a.send({ t: 'claim', slot: 0 });
  b.send({ t: 'claim', slot: 2 });
  await until(() => {
    const sl = a.last('room')!.slots as { owner?: string }[];
    return !!sl[0].owner && !!sl[2].owner;
  });
  a.send({ t: 'start' });
  await until(() => !!a.last('start') && !!b.last('start'));
  // b sends nothing, so the relay's sim waits at tick 0: a may run ahead only so far
  for (let i = 0; i < 20; i++) a.send({ t: 'in', s: 0, f: 1 + i * 64, b: new Array(64).fill(0) });
  a.send({ t: 'hash', tick: 1e9, h: 'far' });
  a.send({ t: 'hash', tick: 60, h: 'x'.repeat(5000) });
  a.send({ t: 'hash', tick: 60, h: 'bogus' });
  a.send({ t: 'hat', hat: 'done' });
  await until(() => JSON.stringify(b.last('room')).includes('"hat":"done"'));
  const relayed = b.got
    .filter((m) => m.t === 'in' && m.s === 0)
    .reduce((n, m) => n + (m.b as number[]).length, 0);
  assert.ok(
    relayed >= 500 && relayed <= 600,
    `the relay took ${relayed} ticks of input while its sim stood still`,
  );
  // b plays on: the relay reaches tick 60, where a's hash is wrong
  for (let i = 0; i < 2; i++) b.send({ t: 'in', s: 2, f: 1 + i * 64, b: new Array(64).fill(0) });
  await until(() => !!b.last('desync'));
  a.send({ t: 'start' });
  a.send({ t: 'hat', hat: 'again' });
  await until(() => JSON.stringify(b.last('room')).includes('"hat":"again"'));
  assert.equal(b.count('start'), 1, 'the match was replaced');
  assert.equal(b.last('room')!.playing, true);
  a.ws.close();
  b.ws.close();
});

test('a screen that gives a slot back and leaves before sending its last inputs does not hang the match', async () => {
  const a = new NetClient(url),
    b = new NetClient(url);
  a.create('Ada', 2);
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo');
  await until(() => a.room!.displays.length === 2);
  a.claim(0);
  b.claim(2);
  await until(() => a.room!.slots[2].owner === 'Bo' && a.room!.slots[0].mine === true);
  a.start();
  await until(() => !!a.session && !!b.session);
  for (let f = 0; f < 200; f++) {
    a.session!.tick(() => 0);
    b.session!.tick(() => 0);
    await yieldNow();
  }
  // the handover is 45 ticks ahead; b is gone before it has sent the inputs up to it
  b.claim(2);
  b.close();
  await until(() => a.room!.displays.length === 1);
  const before = a.session!.stats.confirmed;
  for (let f = 0; f < 900; f++) {
    a.session!.tick(() => B.R);
    await yieldNow();
  }
  assert.ok(
    a.session!.stats.confirmed > before + 500,
    `stalled at ${a.session!.stats.confirmed} (was ${before})`,
  );
  a.close();
});

test('reports are limited per player: a flood saves one file', async () => {
  const c = await raw();
  c.send({ t: 'create', name: 'Ada', size: 2 });
  c.send({ t: 'claim', slot: 0 });
  c.send({ t: 'start' });
  await until(() => !!c.last('start'));
  const before = readdirSync(join(dir, 'reports')).length;
  for (let i = 0; i < 50; i++)
    c.send({ t: 'report', tick: i, slot: 0, note: `flood ${i}\n[relay] forged line` });
  c.send({ t: 'hat', hat: 'done' });
  await until(() => JSON.stringify(c.last('room')).includes('"hat":"done"'));
  // the file is written off the message path: its 'saved' comes a moment later
  await until(() => c.count('saved') >= 1);
  await sleep(100);
  assert.equal(c.count('saved'), 1);
  const files = readdirSync(join(dir, 'reports'));
  assert.equal(files.length, before + 1);
  const saved = gunzipSync(readFileSync(join(dir, 'reports', `${c.last('saved')!.id}.ndjson.gz`))).toString(
    'utf8',
  );
  assert.ok(saved.includes('flood 0 [relay] forged line'), 'the note is kept, without control characters');
  c.ws.close();
});

test('a connection that keeps guessing room codes is closed', async () => {
  const c = await raw();
  for (let i = 0; i < 30; i++) c.send({ t: 'join', room: `000${i % 10}`, name: 'Eve' }); // 0 is not in the alphabet: no such room
  await until(() => c.closed);
  assert.ok(c.count('err') <= 10, `${c.count('err')} guesses were answered`);
  assert.ok(await health());
});

test('a connection that floods messages is closed', async () => {
  const slow = await startRelay(0, { msgRate: 50 });
  try {
    const c = await raw(`ws://127.0.0.1:${slow.port}/ws`);
    c.send({ t: 'create', name: 'Ada', size: 2 });
    for (let i = 0; i < 2000 && !c.closed; i++) {
      try {
        c.send({ t: 'hat', hat: i % 2 ? 'a' : 'b' });
      } catch {
        break;
      }
    }
    await until(() => c.closed);
    assert.ok(c.count('room') <= 101, `${c.count('room')} messages were handled`);
    assert.ok(await health(slow.port));
  } finally {
    await slow.close();
  }
});

test("POST /logs: too big is 413, not a match log is 400, and a screen's upload keeps no player names", async () => {
  const post = (body: string) => fetch(`http://127.0.0.1:${relay.port}/logs`, { method: 'POST', body });
  assert.equal((await post('x'.repeat((4 << 20) + 1))).status, 413);
  assert.equal((await post('hello\n')).status, 400);
  assert.equal((await post('{"t":"input"}\n')).status, 400);
  assert.equal((await post('')).status, 400);
  const before = readdirSync(join(dir, 'uploads')).length;
  const r = await post(
    '{"t":"header"}\n{"t":"marker","tick":5,"slot":1,"kind":"takeover","note":"Ada Lovelace"}\n{"t":"marker","tick":9,"slot":1,"kind":"report","note":"stuck"}\n',
  );
  assert.equal(r.status, 200);
  const { id } = (await r.json()) as { id: string };
  assert.equal(readdirSync(join(dir, 'uploads')).length, before + 1);
  const text = gunzipSync(readFileSync(join(dir, 'uploads', `${id}.ndjson.gz`))).toString('utf8');
  assert.ok(!text.includes('Ada Lovelace') && text.includes('"kind":"takeover"') && text.includes('stuck'));
});

test('the built site: nothing outside it is served, and pages carry the security headers', async () => {
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, bad) => {
      request({ host: '127.0.0.1', port: relay.port, path, method: 'GET', headers }, (res) => {
        let body = '';
        res.on('data', (d) => {
          body += d;
        });
        res.on('end', () => ok({ status: res.statusCode ?? 0, body, headers: res.headers }));
      })
        .on('error', bad)
        .end();
    });
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.ok(home.body.includes('<title>game</title>'));
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.ok(home.headers['referrer-policy']);
  assert.ok(home.headers['strict-transport-security']);
  assert.ok(home.headers['x-request-id']);
  assert.equal(
    home.headers['content-security-policy'],
    "frame-ancestors 'self'",
    'only the game itself may frame it unless FRAME_ANCESTORS names someone',
  );
  assert.equal(home.headers['cache-control'], 'no-cache', 'the page is checked with the server each time');
  for (const p of [
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2fsecret.txt',
    '/%2e%2e%2fsecret.txt',
    '/site/../../secret.txt',
    '//../secret.txt',
    '/..%5csecret.txt',
    '/%00/../secret.txt',
    '/x/..%2f..%2fsecret.txt',
  ]) {
    const r = await get(p);
    assert.ok(!r.body.includes('TOP-SECRET'), `${p} served a file outside the site`);
    assert.ok([200, 400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
  }
  // a path that is not valid UTF-8 is just an unknown page
  assert.ok(!(await get('/%E0%A4%A')).body.includes('TOP-SECRET'));
  // Range requests are answered (Safari needs them for audio), and so are conditional requests
  const range = await get('/', { Range: 'bytes=0-8' });
  assert.equal(range.status, 206);
  assert.equal(range.body, '<!doctype');
  assert.equal((await get('/', { 'If-None-Match': String(home.headers.etag) })).status, 304);
  assert.equal((await get('/some/page')).body, home.body, 'an unknown page path gets the game');
  assert.equal((await get('/health')).body, home.body, 'the old health route is gone: it is a page path now');
});

test('pseudonymous ids reach the header from the relay, and a report is one marker on every log', async () => {
  const a = new NetClient(url),
    b = new NetClient(url),
    p = new NetClient(url);
  a.create('Ada', 2, undefined, 'pX_1');
  await until(() => !!a.room);
  b.join(a.room!.code, 'Bo', 'display', undefined, undefined, 'not a pid <script>'); // dropped: not a short plain id
  p.join(a.room!.code, 'Pho', 'phone', undefined, undefined, 'pY-9');
  await until(() => !!b.room && !!p.room);
  a.claim(0, 'Ada');
  a.claim(1, 'Guest');
  b.claim(2);
  p.claim(3);
  await until(() => a.room!.slots.every((s) => !!s.owner));
  a.start();
  await until(() => !!a.session && !!b.session);
  assert.deepEqual(
    a.session!.header.slots.map((s) => s.pid),
    ['pX_1', 'pX_1-2', undefined, 'pY-9'],
  );
  assert.deepEqual(b.session!.header, a.session!.header, "every screen gets the relay's header");
  assert.ok(!JSON.stringify(a.session!.header).match(/Ada|Guest|Pho|Bo/), 'no names in the header');
  for (let f = 0; f < 120; f++) {
    a.session!.tick(() => 0);
    b.session!.tick(() => 0);
    await yieldNow();
  }
  a.report('screen note', 0);
  p.report('phone note'); // no tick, no slot: the relay stamps both
  const marks = (c: InstanceType<typeof NetClient>) =>
    c.session!.log.filter((l) => l.t === 'marker' && l.kind === 'report');
  await until(() => marks(a).length === 2 && marks(b).length === 2);
  assert.deepEqual(marks(a), marks(b), 'the same marker lines on every screen');
  const phone = marks(a).find((l) => l.t === 'marker' && l.note === 'phone note') as {
    tick: number;
    slot: number;
  };
  assert.equal(phone.slot, 3);
  assert.ok(Number.isInteger(phone.tick) && phone.tick > 0);
  assert.equal(
    marks(a).filter((l) => l.t === 'marker' && l.note === 'screen note').length,
    1,
    'one marker, with its note',
  );
  a.close();
  b.close();
  p.close();
  await until(() =>
    gunzipSync(readFileSync(join(dir, 'matches', readdirSync(join(dir, 'matches')).sort().at(-1)!)))
      .toString('utf8')
      .includes('phone note'),
  );
  const server = lines(
    gunzipSync(readFileSync(join(dir, 'matches', readdirSync(join(dir, 'matches')).sort().at(-1)!))).toString(
      'utf8',
    ),
  );
  assert.deepEqual(
    server.filter((l) => l.t === 'marker' && l.kind === 'report'),
    marks(a),
    "and the relay's log has the same ones",
  );
  assert.ok(!JSON.stringify(server).match(/Ada|Guest|Pho"|"Bo"/), 'no names in the relay log');
});

test('two screens on a fast link get one tick of input delay; a screen alone gets none', async () => {
  const a = await raw(),
    b = await raw();
  a.send({ t: 'create', name: 'Ada', size: 2 });
  await until(() => !!a.last('room'));
  b.send({ t: 'join', room: a.last('room')!.code, name: 'Bo' });
  await until(() => !!b.last('room'));
  a.send({ t: 'claim', slot: 0 });
  b.send({ t: 'claim', slot: 2 });
  await until(() => {
    const sl = a.last('room')!.slots as { owner?: string }[];
    return !!sl[0].owner && !!sl[2].owner;
  });
  // both connections answered the relay's first ping long before this: on one machine the trip is under a tick
  a.send({ t: 'start' });
  await until(() => !!a.last('start') && !!b.last('start'));
  assert.equal(a.last('start')!.delay, 1);
  assert.equal(b.last('start')!.delay, 1);

  const solo = await raw();
  solo.send({ t: 'create', name: 'Cy', size: 2 });
  await until(() => !!solo.last('room'));
  solo.send({ t: 'claim', slot: 0 });
  await until(() => !!(solo.last('room')!.slots as { owner?: string }[])[0].owner);
  solo.send({ t: 'start' });
  await until(() => !!solo.last('start'));
  assert.equal(solo.last('start')!.delay, 0);
});

test('challenge: with one set, hosting a room needs a good token; joining one does not', async () => {
  const asked: (string | undefined)[] = [];
  const guarded = await startRelay(0, {
    challenge: {
      required: true,
      forPage: { provider: 'hcaptcha', siteKey: 'site-key', scriptUrl: 'https://x.test/api.js' },
      passes: (token) => {
        asked.push(token);
        return Promise.resolve(token === 'good-token');
      },
    },
  });
  try {
    const page = await fetch(`http://127.0.0.1:${guarded.port}/api/challenge`);
    assert.deepEqual(await page.json(), {
      provider: 'hcaptcha',
      siteKey: 'site-key',
      scriptUrl: 'https://x.test/api.js',
    });
    const to = `ws://127.0.0.1:${guarded.port}/ws`;
    const host = await raw(to);
    host.send({ t: 'create', name: 'Ada', size: 2 });
    await until(() => host.last('err')?.code === 'challenge');
    host.send({ t: 'create', name: 'Ada', size: 2, challenge: 'bad' });
    await until(() => host.count('err') === 2);
    assert.equal(host.last('room'), undefined, 'no room without a good token');
    host.send({ t: 'create', name: 'Ada', size: 2, challenge: 'good-token' });
    await until(() => !!host.last('room'));
    const guest = await raw(to);
    guest.send({ t: 'join', room: host.last('room')!.code, name: 'Bo' });
    await until(() => !!guest.last('room'));
    assert.deepEqual(asked, [undefined, 'bad', 'good-token']);
    host.ws.close();
    guest.ws.close();
  } finally {
    await guarded.close();
  }
});
