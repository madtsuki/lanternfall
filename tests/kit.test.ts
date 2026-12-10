// The server kit (apps/server/kit): what every madtsuki game server shares, and how the relay uses it. These
// tests hold the promises the playbook's server page makes. The relay reads its settings once, when it starts,
// so each set of settings is tried on a relay of its own: a child process, started and stopped the way a
// container runtime would (SIGTERM).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { loadConfig } from '../apps/server/config';
import { loadKitConfig } from '../apps/server/kit/env';
import { createLogger } from '../apps/server/kit/log';
import { NetClient } from '../src/net/online';

const DEFAULTS = { service: 'game', version: '1.2.3', commit: 'abc1234', port: 4000 };
const REPO = fileURLToPath(new URL('..', import.meta.url));
const SERVER_FOLDER = path.join(REPO, 'apps', 'server');

interface LogLine {
  [field: string]: unknown;
  msg: string;
}

interface StartedRelay {
  base: string;
  socketUrl: string;
  logDir: string;
  /** everything the relay wrote to stdout, as it wrote it */
  output(): string;
  /** the same, one parsed object per line: a line that is not JSON fails the test */
  lines(): LogLine[];
  signal(name: NodeJS.Signals): void;
  /** the exit code, once the process has left */
  exited: Promise<number | null>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, ms = 10_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('timed out');
    await sleep(10);
  }
}

/** A port nothing listens on. PORT=0 is not a way to ask for one: a number that is not above zero is the default. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Start a relay of its own with `settings` in its environment, and wait until it listens. */
async function startRelayProcess(settings: Record<string, string>): Promise<StartedRelay> {
  const port = await freePort();
  const logDir = mkdtempSync(path.join(tmpdir(), 'lanternfall-kit-'));
  // the test runner marks its own process; a relay started from it is not a test and logs like any other
  const { NODE_TEST_CONTEXT: _runner, ...inherited } = process.env;
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/relay.ts'], {
    cwd: REPO,
    env: {
      ...inherited,
      PORT: String(port),
      LOG_DIR: logDir,
      LOG_LEVEL: 'info',
      STATIC_DIR: path.join(logDir, 'no-site'),
      ...settings,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let written = '';
  child.stdout.on('data', (chunk: Buffer) => {
    written += chunk.toString('utf8');
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
  });
  const lines = (): LogLine[] =>
    written
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as LogLine);
  await until(() => written.includes('"listening"'));
  return {
    base: `http://127.0.0.1:${port}`,
    socketUrl: `ws://127.0.0.1:${port}/ws`,
    logDir,
    output: () => written,
    lines,
    signal: (name) => {
      child.kill(name);
    },
    exited,
  };
}

/** The first message a new connection gets back after sending `message`. */
function firstAnswer(socketUrl: string, message: object): Promise<unknown> {
  const socket = new WebSocket(socketUrl);
  return new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('open', () => socket.send(JSON.stringify(message)));
    socket.on('message', (data) => {
      resolve(JSON.parse(data.toString()));
      socket.close();
    });
  });
}

test('settings: a bad number is the default, a flag is on only for 1 or true, telemetry is off', () => {
  const config = loadKitConfig(
    { PORT: 'abc', SHUTDOWN_GRACE_SECONDS: '-4', TRUST_PROXY: 'yes', LOG_LEVEL: 'loud' },
    DEFAULTS,
  );
  assert.equal(config.port, 4000);
  assert.equal(config.shutdownGraceMs, 20_000);
  assert.equal(config.trustProxy, false);
  assert.equal(config.logLevel, 'info');
  assert.equal(config.telemetry.enabled, false);
  assert.equal(config.adminToken, '');
  assert.equal(loadKitConfig({ TRUST_PROXY: 'true' }, DEFAULTS).trustProxy, true);
});

test('settings: the collector address may be pasted with a signal path, and headers are decoded', () => {
  const { telemetry } = loadKitConfig(
    {
      OTEL_ENABLED: '1',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example/v1/traces',
      OTEL_EXPORTER_OTLP_HEADERS: 'x-key=a%20b,broken,other=1',
      OTEL_TRACES_SAMPLE_RATE: '7',
    },
    DEFAULTS,
  );
  assert.equal(telemetry.enabled, true);
  assert.equal(telemetry.endpoint, 'https://collector.example');
  assert.deepEqual(telemetry.headers, { 'x-key': 'a b', other: '1' });
  assert.equal(telemetry.sampleRate, 1);
});

test("the relay's own settings: standard names and defaults, and a bad number is never zero", () => {
  const defaults = loadConfig({});
  assert.equal(defaults.kit.service, 'lanternfall');
  assert.equal(defaults.port, 8787);
  assert.equal(defaults.frameAncestors, "'self'");
  assert.equal(defaults.trustProxy, false);
  assert.equal(defaults.retention.maxAgeMs, 30 * 86_400_000);
  assert.equal(defaults.oldRetentionName, false);

  const broken = loadConfig({
    PORT: '',
    LOG_MAX_MB: '',
    LOG_RETENTION_DAYS: 'soon',
    MAX_ROOMS: '0',
    MAX_CONNS: '-1',
    MSG_RATE: 'NaN',
    TRUST_PROXY: 'yes',
    FRAME_ANCESTORS: '',
  });
  assert.equal(broken.port, 8787);
  assert.equal(broken.retention.maxBytes, 1024 * (1 << 20));
  assert.equal(broken.retention.maxAgeMs, 30 * 86_400_000);
  assert.equal(broken.maxRooms, 100);
  assert.equal(broken.maxConnections, 4000);
  assert.equal(broken.messageRate, 2000);
  assert.equal(broken.trustProxy, false);
  assert.equal(broken.frameAncestors, "'self'");
});

test('LOG_RETENTION_DAYS is the name; a deploy that still sets LOG_KEEP_DAYS keeps its period', () => {
  const old = loadConfig({ LOG_KEEP_DAYS: '7' });
  assert.equal(old.retention.maxAgeMs, 7 * 86_400_000);
  assert.equal(old.oldRetentionName, true);
  const both = loadConfig({ LOG_KEEP_DAYS: '7', LOG_RETENTION_DAYS: '3' });
  assert.equal(both.retention.maxAgeMs, 3 * 86_400_000);
  assert.equal(both.oldRetentionName, false);
});

test('logs: an address, a name or a note never reaches a line, wherever it is put', async () => {
  const lines: string[] = [];
  const log = await createLogger({ ...loadKitConfig({ LOG_LEVEL: 'info' }, DEFAULTS) }, (line) =>
    lines.push(line),
  );
  log.info(
    {
      address: '203.0.113.9',
      player: { name: 'Sam', ip: '203.0.113.9' },
      note: 'hello',
      map: 'night_garden',
    },
    'joined',
  );
  const text = lines.join('');
  assert.equal(lines.length, 1);
  assert.ok(!text.includes('203.0.113.9') && !text.includes('Sam') && !text.includes('hello'));
  const line = JSON.parse(text) as Record<string, unknown>;
  assert.equal(line.map, 'night_garden');
  assert.equal(line.service, 'game');
  assert.equal(line.msg, 'joined');
});

test('http: health, readiness, version and the guest identity answer; headers are set; no debug routes', async () => {
  const relay = await startRelayProcess({});
  try {
    const health = await fetch(`${relay.base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { ok: boolean }).ok, true);
    assert.equal((await fetch(`${relay.base}/readyz`)).status, 200);
    const version = (await (await fetch(`${relay.base}/version`)).json()) as Record<string, string>;
    assert.equal(version.service, 'lanternfall');
    assert.equal(typeof version.version, 'string');
    assert.equal(typeof version.commit, 'string');
    const me = await fetch(`${relay.base}/api/me`);
    assert.deepEqual(await me.json(), { kind: 'guest' });
    assert.equal(me.headers.get('cache-control'), 'no-store');
    assert.equal(me.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((me.headers.get('strict-transport-security') ?? '').includes('max-age='));
    assert.equal(me.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.ok((me.headers.get('x-request-id') ?? '').length > 0);
    assert.equal((await fetch(`${relay.base}/nothing-here`)).status, 404);
    // without ADMIN_TOKEN the debug routes do not exist: 404, not 401
    assert.equal((await fetch(`${relay.base}/debug/vars`)).status, 404);
    assert.equal((await fetch(`${relay.base}/debug/profile?seconds=1`)).status, 404);
  } finally {
    relay.signal('SIGTERM');
  }
  // nothing in play: the stop does not wait for the grace
  const started = Date.now();
  assert.equal(await relay.exited, 0);
  assert.ok(Date.now() - started < 5_000);
  const requests = relay.lines().filter((line) => line.msg === 'request');
  assert.ok(
    requests.some((line) => line.path === '/version' && typeof line.requestId === 'string'),
    'a request is one line with its id',
  );
  assert.ok(!requests.some((line) => line.path === '/healthz' || line.path === '/readyz'), 'health is quiet');
});

test('http: the frame rule is a setting, and the debug routes need the admin token', async () => {
  const relay = await startRelayProcess({
    FRAME_ANCESTORS: "'self' https://portal.example",
    ADMIN_TOKEN: 'correct-horse',
  });
  try {
    const version = await fetch(`${relay.base}/version`);
    assert.equal(
      version.headers.get('content-security-policy'),
      "frame-ancestors 'self' https://portal.example",
    );
    assert.equal((await fetch(`${relay.base}/debug/vars`)).status, 401);
    const wrong = await fetch(`${relay.base}/debug/vars`, { headers: { authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);
    const admin = { headers: { authorization: 'Bearer correct-horse' } };
    const right = await fetch(`${relay.base}/debug/vars`, admin);
    assert.equal(right.status, 200);
    const vars = (await right.json()) as Record<string, unknown>;
    assert.equal(vars.rooms, 0);
    assert.equal(vars.connections, 0);
    assert.equal(vars.matchesInPlay, 0);
    assert.equal(typeof vars.rssBytes, 'number');
    const profile = await fetch(`${relay.base}/debug/profile?seconds=1`, admin);
    assert.equal(profile.status, 200);
    assert.ok(Array.isArray(((await profile.json()) as { nodes: unknown[] }).nodes));
  } finally {
    relay.signal('SIGTERM');
  }
  assert.equal(await relay.exited, 0);
  assert.ok(!relay.output().includes('correct-horse'), 'the admin token is never logged');
});

test('SIGTERM: not ready, no new rooms or matches, a match in play gets the grace, is saved, then exit 0', async () => {
  const graceMs = 1_500;
  const relay = await startRelayProcess({ SHUTDOWN_GRACE_SECONDS: String(graceMs / 1000) });
  const playing = new NetClient(relay.socketUrl);
  const waiting = new NetClient(relay.socketUrl);
  const refused: (string | undefined)[] = [];
  waiting.onError = (_message, code) => {
    refused.push(code);
  };
  playing.create('Ada', 2);
  waiting.create('Bo', 2);
  await until(() => !!playing.room && !!waiting.room);
  const roomCode = playing.room!.code;
  playing.claim(0);
  playing.start();
  await until(() => !!playing.session);

  relay.signal('SIGTERM');
  const stopStarted = Date.now();
  await until(() => relay.output().includes('"draining"'));
  const ready = await fetch(`${relay.base}/readyz`);
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { ok: false, reason: 'draining' });
  // liveness is a different question: the process is fine, so nothing should restart it
  assert.equal((await fetch(`${relay.base}/healthz`)).status, 200);

  const lateRoom = await firstAnswer(relay.socketUrl, { t: 'create', name: 'Cy', size: 2 });
  assert.deepEqual(
    { t: (lateRoom as { t: string }).t, code: (lateRoom as { code: string }).code },
    { t: 'err', code: 'busy' },
    'no new room on a stopping relay',
  );
  waiting.start();
  await until(() => refused.length > 0);
  assert.deepEqual(refused, ['busy'], 'no new match in a room that was open before the stop');

  assert.equal(await relay.exited, 0);
  const waited = Date.now() - stopStarted;
  assert.ok(waited >= graceMs - 100 && waited < graceMs + 4_000, `waited the grace (${waited} ms)`);
  playing.close();
  waiting.close();
  await assert.rejects(fetch(`${relay.base}/healthz`));

  const saved = readdirSync(path.join(relay.logDir, 'matches'));
  assert.equal(saved.length, 1);
  assert.ok(
    saved[0].endsWith(`-${roomCode}-shutdown.ndjson.gz`),
    'the cut match is saved, named by its room',
  );

  const said = relay.lines();
  const phrases = said.map((line) => line.msg);
  for (const phrase of ['listening', 'match started', 'stopping', 'draining', 'match finished']) {
    assert.ok(phrases.includes(phrase), `a "${phrase}" line`);
  }
  const finished = said.find((line) => line.msg === 'match finished');
  assert.equal(finished?.reason, 'shutdown');
  assert.equal(finished?.size, 2);
  assert.ok(said.every((line) => line.service === 'lanternfall'));
  // a saved file's name carries the room code; a log line never does, and never a player's name
  const text = relay.output();
  assert.ok(!text.includes(roomCode), 'no room code in any log line');
  assert.ok(!text.includes('Ada') && !text.includes('"Bo"'), 'no name in any log line');
});

/** A socket that hosts a room and stays open; `answer` is the relay's first word on it (`room` or `err`). */
function host(socketUrl: string): { socket: WebSocket; answer: Promise<{ t: string; code?: string }> } {
  const socket = new WebSocket(socketUrl);
  const answer = new Promise<{ t: string; code?: string }>((resolve, reject) => {
    socket.on('error', reject);
    socket.on('open', () => socket.send(JSON.stringify({ t: 'create', name: 'Ada', size: 2 })));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as { t: string; code?: string };
      if (message.t === 'room' || message.t === 'err') {
        resolve(message);
      }
    });
  });
  return { socket, answer };
}

test('rooms per address: one address hosts a few rooms and no more, until one of them closes', async () => {
  const relay = await startRelayProcess({ MAX_ROOMS_PER_IP: '2' });
  try {
    const first = host(relay.socketUrl);
    const second = host(relay.socketUrl);
    assert.equal((await first.answer).t, 'room');
    assert.equal((await second.answer).t, 'room');
    const third = host(relay.socketUrl);
    assert.deepEqual(
      { t: (await third.answer).t, code: (await third.answer).code },
      { t: 'err', code: 'too_many_rooms' },
    );
    third.socket.close();
    // by default the page is told no challenge is needed
    const challenge = await fetch(`${relay.base}/api/challenge`);
    assert.deepEqual(await challenge.json(), { provider: null });
    first.socket.close();
    let reopened = false;
    for (let tries = 0; tries < 50 && !reopened; tries++) {
      const again = host(relay.socketUrl);
      reopened = (await again.answer).t === 'room';
      again.socket.close();
      await sleep(20);
    }
    assert.ok(reopened, 'a closed room frees its place');
    second.socket.close();
  } finally {
    relay.signal('SIGTERM');
    await relay.exited;
  }
});

test('the kit stands alone: it imports packages and its own files, nothing of the game', () => {
  const folder = path.join(SERVER_FOLDER, 'kit');
  for (const file of readdirSync(folder)) {
    const source = readFileSync(path.join(folder, file), 'utf8');
    for (const match of source.matchAll(/from '([^']+)'|import\('([^']+)'\)/g)) {
      const target = match[1] ?? match[2] ?? '';
      assert.ok(!target.startsWith('..') && !target.includes('lanternfall'), `${file} imports ${target}`);
    }
    assert.ok(!/\bconsole\./.test(source), `${file} uses console`);
    assert.ok(!source.toLowerCase().includes('lanternfall'), `${file} knows which game it is in`);
  }
});

test('the game never reaches around the kit: no console, no process.on, no health route of its own', () => {
  const files = readdirSync(SERVER_FOLDER).filter((file) => file.endsWith('.ts'));
  assert.ok(files.includes('relay.ts'));
  for (const file of files) {
    const source = readFileSync(path.join(SERVER_FOLDER, file), 'utf8');
    assert.ok(!/\bconsole\./.test(source), `${file} uses console`);
    assert.ok(!/\bprocess\.(on|once)\(/.test(source), `${file} listens on the process`);
    assert.ok(!/['"`]\/health/.test(source), `${file} answers a health route`);
    if (file !== 'config.ts') {
      assert.ok(!/\bprocess\.env\b/.test(source), `${file} reads the environment after start`);
    }
  }
});
