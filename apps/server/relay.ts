// Lanternfall relay (AGENTS.md §2): rooms, input relay, canonical log, checksum verification, log + report uploads.
// The relay runs the same sim headless: once every human input for a tick is in, it steps its own Match,
// so its log is the canonical one and it can tell which peer desynced.
// It also serves the built web app (dist/) on the same port (site.ts). Settings: config.ts.   npm run relay
// Logs, telemetry, health, stopping and identity come from the server kit (kit/, playbook server.md): nothing
// here calls `console` or `process.on`, or answers a health check itself.
// Addresses are only ever held in memory for limits: never logged, never written to a match log (AGENTS.md §6).
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { randomInt } from 'node:crypto';
import { getRequestListener } from '@hono/node-server';
import type { Span } from '@opentelemetry/api';
import { WebSocketServer, WebSocket } from 'ws';
import { Match, lineup, SlotSpec, simBuild } from '../../src/net/match';
import {
  S2C,
  type ErrCode,
  Kind,
  LobbySlot,
  PHONE_GRACE_MS,
  SCREEN_GRACE_MS,
  SCREEN_COVER_MS,
  Past,
  inputDelayFor,
  HANDOVER_MARGIN,
  ROOM_ALPHABET,
} from '../../src/net/protocol';
import { c2sSchema } from '../../src/net/protocol-schema';
import type { C2SMessage } from '../../src/net/protocol-schema';
import type { Team } from '../../src/sim/sim';
import { MAPS, DEFAULT_MAP, cleanOverrides, type TuneOverrides } from '../../src/sim/world';
import { APP_VERSION, GIT_COMMIT } from '../../src/version';
import { config } from './config';
import {
  createChallenge,
  guestsOnly,
  headersOf,
  stopOnSignal,
  tracer,
  watchRuntime,
  type Challenge,
  type IdentityProvider,
} from './kit/index';
import {
  abandonedLogsPerAddress,
  addressOf,
  allowed,
  clocksPerConnection,
  exhausted,
  forget,
  messageLimiter,
  reportsPerConnection,
  wrongCodesPerAddress,
} from './limits';
import { saveLog, timestamp } from './logs';
import {
  connectionGauge,
  log,
  matchSeconds,
  matchesFinished,
  matchesStarted,
  refusals,
  roomGauge,
  telemetry,
  type CutShort,
  type EndReason,
  type MatchFacts,
  rootLog,
} from './observe';
import { createSite } from './site';

/** wrong room codes one connection may try before it is closed */
const WRONG_CODES_PER_CONNECTION = 10;
/** the relay's own sim steps at most this many ticks before letting other rooms' messages in */
const STEP_BUDGET = 120;
/** how far past the relay's own sim a screen's inputs, clock and hashes may reach */
const AHEAD = 600;
const HEARTBEAT_MS = 30_000;
/** a WebRTC signaling message (offer, answer, candidate) is small; anything bigger is not one */
const MAX_SIGNAL_LENGTH = 16 << 10;
const MAX_ROOM_MEMBERS = 16;
/** how often a stopping relay looks whether the matches it is waiting for are over */
const DRAIN_POLL_MS = 250;

/** `id`: a display's number in its room; `pid`: unique per connection, names a phone in WebRTC signaling */
interface Client {
  ws: WebSocket;
  name: string;
  room: Room | null;
  kind: Kind;
  id: number;
  pid: number;
  attach: Client | null;
  /** a phone's or a screen's secret: a new connection that names it takes this client over (same slots, same pid) */
  key?: string;
  /** set on a new connection that resumed a phone or a screen: its messages are that client's */
  alias?: Client;
  /** a phone or screen whose connection dropped leaves when this fires, unless it resumes first */
  grace?: ReturnType<typeof setTimeout>;
  /** a screen whose connection dropped mid-match gets bots on its slots when this fires, unless it resumes first */
  coverTimer?: ReturnType<typeof setTimeout>;
  /** a dropped screen whose slots bots are playing until it is back: it keeps its claims */
  covered?: boolean;
  /** the wardrobe hat this device's players wear (cosmetic: only shown in the lobby's slots) */
  hat?: string;
  /** where it connected from, for limits only: never logged or saved */
  ip: string;
  /** wrong room codes it tried */
  badJoins: number;
  /** the device's pseudonymous player id (random, client-made, never a name): copied to its players' slots in the match header */
  player?: string;
  /** the madtsuki account behind this connection, or null for a guest: everyone, until madtsuki.com issues sessions */
  account: string | null;
}
let nextPid = 1;
/** who plays a slot: `by` claimed it (a display's own player, or a phone); `display` runs its input */
interface Claim {
  by: Client;
  name: string;
  display: Client;
}
interface Live {
  m: Match;
  inp: number[][];
  newest: number[];
  /** per slot, which display sends its input from which tick on (null = a bot) */
  auth: { from: number; c: Client | null }[][];
  clock: number;
  hashes: Map<number, string>;
  pending: Map<number, { h: string; c: Client }[]>;
  desynced: boolean;
  saved: boolean;
  /** screens whose hash differed from the relay's */
  bad: Set<Client>;
  /** advance() ran out of budget and continues on the next turn of the event loop */
  resuming: boolean;
  /** what this match's metrics are split by, when it started (wall clock) and its span */
  facts: MatchFacts;
  startedAt: number;
  span: Span;
}

class Room {
  size = 3;
  map = DEFAULT_MAP;
  /** the room's Advanced rules: tuning overrides for its next match, already cleaned */
  tune: TuneOverrides = {};
  claims: (Claim | null)[] = [];
  members: Client[] = [];
  live: Live | null = null;
  nextId = 1;
  /** the address that opened it, for the cap on rooms per address: memory only, like every address here */
  readonly openedFrom: string;
  constructor(
    readonly code: string,
    public host: Client,
  ) {
    this.openedFrom = host.ip;
    this.resize(3);
  }

  get displays(): Client[] {
    return this.members.filter((m) => m.kind === 'display');
  }
  layout(): { team: Team; role: 'matriarch' | 'glimmer' }[] {
    const out: { team: Team; role: 'matriarch' | 'glimmer' }[] = [];
    for (const team of [0, 1] as Team[]) {
      out.push({ team, role: 'matriarch' });
      for (let i = 1; i < this.size; i++) out.push({ team, role: 'glimmer' });
    }
    return out; // same order as lineup(): slot index in the lobby == slot index in the match
  }
  resize(size: number) {
    this.size = Math.max(2, Math.min(5, size | 0));
    const old = this.claims;
    const lay = this.layout();
    this.claims = lay.map(() => null);
    // keep each claim on the same team and role where it still fits
    const half = old.length / 2;
    old.forEach((c, i) => {
      if (!c) return;
      const want = { team: i < half ? 0 : 1, role: i % half === 0 ? 'matriarch' : 'glimmer' };
      const j = lay.findIndex((l, k) => l.team === want.team && l.role === want.role && !this.claims[k]);
      if (j >= 0) this.claims[j] = c;
    });
  }
  broadcastLobby() {
    const lay = this.layout();
    const displays = this.displays;
    for (const c of this.members) {
      const slots: LobbySlot[] = lay.map((l, i) => {
        const k = this.claims[i];
        return k
          ? {
              ...l,
              owner: k.name,
              display: k.display.id,
              phone: k.by.kind === 'phone',
              mine: k.by === c,
              ...(k.by.kind === 'phone' ? { pid: k.by.pid } : {}),
              ...(k.by.hat ? { hat: k.by.hat } : {}),
            }
          : { ...l };
      });
      send(c, {
        t: 'room',
        code: this.code,
        host: c === this.host,
        size: this.size,
        map: this.map,
        ...(Object.keys(this.tune).length > 0 ? { tune: this.tune } : {}),
        slots,
        players: this.members.filter((m) => m.kind === 'phone').map((m) => m.name),
        displays: displays.map((d) => ({ id: d.id, label: d.name, me: d === c, host: d === this.host })),
        me: { kind: c.kind, display: c.kind === 'display' ? c.id : (c.attach?.id ?? 0) },
        playing: !!this.live,
        lan: config.lanAddress,
        ice: config.iceServers,
        sim: simBuild(),
      });
    }
  }
}

const rooms = new Map<string, Room>();
/** the relay is stopping: no new rooms and no new matches, while the matches in play get their grace */
let draining = false;
const send = (c: Client, m: S2C) => {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(m));
};
const err = (c: Client, code: ErrCode, msg: string) => {
  refusals.add(1, { code });
  send(c, { t: 'err', msg, code });
};
/** told to anyone who asks a stopping relay for a new room or a new match: their next try lands on the next one */
const refuseWhileStopping = (client: Client) =>
  err(client, 'busy', 'The game server is restarting. Try again in a moment.');
/** a free room code. Rooms are capped (MAX_ROOMS) far below the million codes, so a few tries find one; it gives up rather than spin. */
const newCode = () => {
  for (let i = 0; i < 1000; i++) {
    const s = Array.from({ length: 4 }, () => ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)]).join('');
    if (!rooms.has(s)) return s;
  }
  throw new Error('no free room code');
};
const authAt = (L: Live, s: number, t: number) => {
  let c: Client | null = null;
  for (const a of L.auth[s]) if (a.from <= t) c = a.c;
  return c;
};

/** a tick no display has simulated yet: every display applies the handover there */
function handoverTick(L: Live): number {
  return Math.max(L.clock, L.m.s.tick, ...L.newest) + HANDOVER_MARGIN;
}

/** a free slot gets a player: before the match, or mid-match (taking over its bot) */
function take(r: Room, i: number, k: Claim) {
  r.claims[i] = k;
  const L = r.live;
  if (!L) return;
  // its screen is away and bots cover for it: the slot is handed over when the screen is back (resumeDisplay)
  if (k.display.covered) return;
  const at = handoverTick(L);
  L.m.schedule(i, true, at); // no name: the relay's log names players by slot only (the 'hand' message carries the name for the screens)
  L.auth[i].push({ from: at, c: k.display });
  L.newest[i] = Math.max(L.newest[i], at - 1);
  for (const d of r.displays)
    send(d, { t: 'hand', s: i, human: true, at, mine: d === k.display, name: k.name });
}

/** a player gives a slot back (or leaves): before the match it is just free; mid-match its bot takes over */
function release(r: Room, i: number, displayGone: boolean) {
  const k = r.claims[i];
  if (!k) return;
  r.claims[i] = null;
  const L = r.live;
  if (!L) return;
  const at = handoverTick(L);
  if (!L.m.handovers.humanAt(i, at)) {
    // a bot already plays it (it covered for a screen that dropped): there is nothing to hand over
    for (const m of r.members) send(m, { t: 'drop', slot: i, name: k.name });
    return;
  }
  L.m.schedule(i, false, at);
  L.auth[i].push({ from: at, c: null });
  for (const d of r.displays) send(d, { t: 'hand', s: i, human: false, at, mine: false });
  for (const m of r.members) send(m, { t: 'drop', slot: i, name: k.name });
  if (displayGone && L.newest[i] < at - 1) {
    // nobody is left to send its last inputs: they are empty
    const f = L.newest[i] + 1,
      b = new Array(at - f).fill(0);
    for (let x = 0; x < b.length; x++) if (L.inp[i][f + x] === undefined) L.inp[i][f + x] = 0;
    L.newest[i] = at - 1;
    for (const d of r.displays) send(d, { t: 'in', s: i, f, b });
  }
}

/** A screen left. A slot it had already given back (or moved off) still waits for its inputs up to the handover tick, and
 *  nobody else can send them: they are empty, and the other screens are told, or the match would wait forever. */
function orphaned(r: Room, gone: Client) {
  const L = r.live;
  if (!L) return;
  L.auth.forEach((list, s) => {
    list.forEach((a, j) => {
      const next = list[j + 1];
      if (a.c !== gone || !next) return;
      let run: number[] = [],
        runF = 0;
      const flush = () => {
        if (run.length) for (const d of r.displays) send(d, { t: 'in', s, f: runF, b: run });
        run = [];
      };
      for (let t = Math.max(1, a.from); t < next.from; t++) {
        if (L.inp[s][t] !== undefined || !L.m.handovers.humanAt(s, t)) {
          flush();
          continue;
        }
        L.inp[s][t] = 0;
        if (!run.length) runF = t;
        run.push(0);
      }
      flush();
      L.newest[s] = Math.max(L.newest[s], next.from - 1);
    });
  });
}

/** A screen has been gone for a moment mid-match and other screens are waiting for its inputs: bots play its slots
 *  from a tick nobody has simulated yet. It keeps its claims, and gets the slots back when it resumes. */
function coverDisplay(display: Client): void {
  const room = display.room;
  const live = room?.live;
  if (!room || !live || room.displays.length <= 1) return;
  display.covered = true;
  const at = handoverTick(live);
  room.claims.forEach((claim, slot) => {
    if (claim?.display !== display || !live.m.handovers.humanAt(slot, at)) return;
    live.m.schedule(slot, false, at);
    live.auth[slot].push({ from: at, c: null });
    for (const other of room.displays) send(other, { t: 'hand', s: slot, human: false, at, mine: false });
  });
  // what it never sent before the bots take over is empty, or the others would still wait for it
  orphaned(room, display);
  advance(room);
}

function stopCover(c: Client): void {
  clearTimeout(c.coverTimer);
  c.coverTimer = undefined;
  c.covered = false;
}

function leave(c: Client) {
  clearTimeout(c.grace);
  c.grace = undefined;
  stopCover(c);
  const r = c.room;
  if (!r) return;
  c.room = null;
  r.members = r.members.filter((m) => m !== c);
  if (c.kind === 'display') {
    r.claims.forEach((k, i) => {
      if (k && k.display === c) release(r, i, true);
    });
    orphaned(r, c);
    const left = r.displays;
    if (!left.length) {
      for (const m of r.members) {
        m.room = null;
        err(m, 'room_closed', 'The last screen left, so the room closed.');
      }
      if (r.live) saveAbandoned(r.live, r.code, c.ip).catch(logDropped);
      r.live = null;
      rooms.delete(r.code);
      return;
    }
    if (r.host === c) r.host = left[0];
    for (const m of r.members) if (m.attach === c) m.attach = r.host;
  } else {
    r.claims.forEach((k, i) => {
      if (k && k.by === c) release(r, i, false);
    });
  }
  if (r.live) advance(r);
  r.broadcastLobby();
}

/** each connection's round trip to the relay in ms, smoothed, from its pings; kept only while it is open */
const roundTripMs = new WeakMap<WebSocket, number>();
const pingSentAt = new WeakMap<WebSocket, number>();

function sendPing(socket: WebSocket): void {
  pingSentAt.set(socket, performance.now());
  socket.ping();
}

function onPong(socket: WebSocket): void {
  const sent = pingSentAt.get(socket);
  if (sent === undefined) return;
  pingSentAt.delete(socket);
  const sample = performance.now() - sent;
  const before = roundTripMs.get(socket);
  roundTripMs.set(socket, before === undefined ? sample : (before + sample) / 2);
}

/**
 * Input delay for display `d`. One screen has nobody to roll back against, so delay only adds latency. Otherwise it
 * follows how long this display's inputs take to reach the farthest other display through the relay: half its own
 * round trip plus half the slowest other's.
 */
function delayFor(r: Room, d: Client): number {
  if (r.displays.length <= 1) return 0;
  const own = roundTripMs.get(d.ws);
  const others = r.displays.filter((o) => o !== d).map((o) => roundTripMs.get(o.ws));
  if (own === undefined || others.some((ms) => ms === undefined)) return inputDelayFor(null);
  return inputDelayFor((own + Math.max(...(others as number[]))) / 2);
}

function start(r: Room) {
  const seed = randomInt(1, 2 ** 31);
  const slots: SlotSpec[] = lineup(seed, r.size, [], ['silver', 'silver']);
  // a claimed slot keeps its bot's name and tier: that bot takes over if the player leaves
  // its pseudonymous id comes from the relay's roster, so every screen gets the same header; a screen's second and
  // third players are other people on the same device (-2, -3)
  const seen = new Map<Client, number>();
  r.claims.forEach((k, i) => {
    if (!k) return;
    const n = (seen.get(k.by) ?? 0) + 1;
    seen.set(k.by, n);
    const pid = k.by.player ? (n > 1 ? `${k.by.player}-${n}` : k.by.player) : undefined;
    slots[i] = {
      ...slots[i],
      kind: 'human',
      device: k.by.kind === 'phone' ? 'phone' : 'net',
      ...(pid ? { pid } : {}),
    };
  });
  const m = Match.create(seed, slots, 'relay', r.map, r.tune);
  m.header.created = new Date().toISOString();
  const facts: MatchFacts = { map: r.map, size: r.size };
  matchesStarted.add(1, facts);
  log.info(facts, 'match started');
  r.live = {
    m,
    inp: slots.map(() => []),
    newest: slots.map(() => 0),
    auth: r.claims.map((k) => [{ from: 1, c: k?.display ?? null }]),
    clock: 0,
    hashes: new Map(),
    pending: new Map(),
    desynced: false,
    saved: false,
    bad: new Set(),
    resuming: false,
    facts,
    startedAt: Date.now(),
    span: tracer().startSpan('match', {
      attributes: { 'lanternfall.map': facts.map, 'lanternfall.size': facts.size },
    }),
  };
  // one screen (a TV with phones, or a laptop alone): nobody to roll back against, so input delay only adds latency
  for (const d of r.displays)
    send(d, {
      t: 'start',
      header: m.header,
      mine: r.claims.flatMap((k, i) => (k?.display === d ? [i] : [])),
      delay: delayFor(r, d),
    });
  // a screen that dropped and has not come back yet cannot send for its slots: the others must not wait for it
  for (const d of r.displays) if (d.grace) coverDisplay(d);
  r.broadcastLobby();
}

/** a screen joins a running match: it gets the header, every handover and every human input the relay holds, and replays
 *  them to catch up. From then on it gets every 'in' like the others; it holds no slots until it claims one. */
function lateStart(r: Room, d: Client) {
  const L = r.live!;
  const { m } = L;
  const runs = L.inp.map((inp) => {
    const out: [number, number, number][] = [];
    for (let t = 1; t < inp.length; t++) {
      const b = inp[t];
      if (b === undefined) continue;
      const last = out[out.length - 1];
      if (last && last[0] + last[1] === t && last[2] === b) last[1]++;
      else out.push([t, 1, b]);
    }
    return out;
  });
  const past: Past = {
    hand: m.handovers.all.map((h) => ({ ...h })),
    runs,
    at: Math.max(L.clock, m.s.tick, ...L.newest),
  };
  send(d, { t: 'start', header: m.header, mine: [], delay: delayFor(r, d), past });
}

/** between matches: swap the teams (each player keeps their role), or shuffle every player into random slots */
function arrange(r: Room, how: 'swap' | 'shuffle') {
  const n = r.size,
    old = r.claims;
  if (how === 'swap') {
    r.claims = old.map((_, i) => old[i < n ? i + n : i - n]);
    return;
  }
  const next = [...old];
  for (let i = next.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [next[i], next[j]] = [next[j], next[i]];
  }
  r.claims = next;
}

/** advance() ran out of budget: go on at the next turn of the event loop, once */
function resumeLater(room: Room, live: Live) {
  if (live.resuming) return;
  live.resuming = true;
  setImmediate(() => {
    live.resuming = false;
    if (room.live !== live) return;
    try {
      advance(room);
    } catch (error) {
      logDropped(error);
    }
  });
}

/** step the canonical match as far as every human input allows (and, with no humans, as far as the displays are) */
function advance(r: Room) {
  const L = r.live;
  if (!L) return;
  const { m } = L;
  const horizon = Math.max(L.clock, ...L.newest);
  let budget = STEP_BUDGET;
  while (m.s.winner < 0) {
    const t = m.s.tick + 1;
    if (t > horizon) break;
    if (m.header.slots.some((_, i) => m.handovers.humanAt(i, t) && L.inp[i][t] === undefined)) break;
    // a long run (a room of bots racing ahead) is stepped in slices, so one room cannot hold up the others
    if (--budget < 0) {
      resumeLater(r, L);
      break;
    }
    m.tick((slot) => L.inp[slot][t] ?? 0);
    const last = m.log[m.log.length - 1];
    if (last.t === 'hash') {
      L.hashes.set(last.tick, last.h);
      L.hashes.delete(last.tick - 60 * 30);
      for (const p of L.pending.get(last.tick) ?? []) check(r, last.tick, p.h, p.c);
      L.pending.delete(last.tick);
    }
  }
  if (m.s.winner >= 0 && !L.saved) {
    void saveMatch(L, r.code, 'end');
    r.live = null; // back to the lobby: same room, same claims, ready for a rematch
    r.broadcastLobby();
  }
}

/** compare a peer's hash with the relay's own; peers can run ahead of the relay, so park early ones */
function check(r: Room, tick: number, h: string, c: Client) {
  const L = r.live!;
  const mine = L.hashes.get(tick);
  if (mine === undefined) {
    // only a tick the relay will hash soon, one hash per screen, and a bounded number of parked ticks
    if (tick <= L.m.s.tick || tick > L.m.s.tick + 2 * AHEAD || tick % L.m.header.hashEvery !== 0) return;
    const at = L.pending.get(tick) ?? [];
    if (at.some((p) => p.c === c) || (!at.length && L.pending.size >= 64)) return;
    at.push({ h, c });
    L.pending.set(tick, at);
    return;
  }
  if (mine === h) return;
  L.bad.add(c);
  if (!L.desynced) {
    L.desynced = true;
    L.m.log.push({
      t: 'marker',
      tick,
      slot: -1,
      kind: 'desync',
      note: `a peer's hash ${h} differs from the relay's ${mine} at tick ${tick}`,
    });
    for (const c of r.members) send(c, { t: 'desync', tick });
  }
}

/** how a match is over, as its saved file is named: played to a win, or cut short */
type Ending = 'end' | CutShort;

/** how a match ended, for metrics and log lines: the way it was won, or why it was cut short */
function endReason(live: Live, ending: Ending): EndReason {
  const wonBy = live.m.s.winBy;
  if (wonBy !== '') return wonBy;
  // 'end' is only said of a match with a winner
  return ending === 'end' ? 'abandoned' : ending;
}

/** A match is over, once: it is counted and timed, its span closes, and nothing saves it twice. False when it
 *  was over already. */
function finishMatch(live: Live, ending: Ending): boolean {
  if (live.saved) return false;
  live.saved = true;
  const ended = { ...live.facts, reason: endReason(live, ending) };
  const seconds = (Date.now() - live.startedAt) / 1000;
  matchesFinished.add(1, ended);
  matchSeconds.record(seconds, ended);
  live.span.setAttributes({ 'lanternfall.reason': ended.reason, 'lanternfall.ticks': live.m.s.tick });
  live.span.end();
  log.info({ ...ended, seconds: Math.round(seconds), ticks: live.m.s.tick }, 'match finished');
  return true;
}

/** save a match's log, once; `ending` says how it ended */
async function saveMatch(live: Live, roomCode: string, ending: Ending): Promise<void> {
  if (!finishMatch(live, ending)) return;
  // the file's name carries the room code; the log line must not (the room may still be open)
  const file = await saveLog('matches', `${timestamp()}-${roomCode}-${ending}`, live.m.ndjson());
  if (file) log.info({ folder: 'matches', ending }, 'match log saved');
}

/** the last screen left mid-match: a match nobody played, or one of many from one address, is not worth a file */
async function saveAbandoned(live: Live, roomCode: string, address: string): Promise<void> {
  const worthAFile = live.m.s.tick >= 60 && (await allowed(abandonedLogsPerAddress, address));
  if (!worthAFile) {
    finishMatch(live, 'abandoned');
    return;
  }
  await saveMatch(live, roomCode, 'abandoned');
}

/** Nothing a client sends may take the relay down: what a handler throws is reported, with its stack, and the
 *  room goes on. */
function logDropped(error: unknown): void {
  log.error({ err: error }, 'handler threw');
}

// ------------------------------------------------------------------ messages from clients
type MessageOf<T extends C2SMessage['t']> = Extract<C2SMessage, { t: T }>;

/** how many rooms an address has open: the rooms are few (MAX_ROOMS), so counting them is cheap */
function roomsOpenedFrom(address: string): number {
  let count = 0;
  for (const room of rooms.values()) count += room.openedFrom === address ? 1 : 0;
  return count;
}

async function onCreate(client: Client, message: MessageOf<'create'>, challenge: Challenge): Promise<void> {
  if (draining) {
    refuseWhileStopping(client);
    return;
  }
  if (!(await challenge.passes(message.challenge))) {
    err(
      client,
      'challenge',
      'We could not check that a person is hosting. Turn off any blocker for this page and try again.',
    );
    return;
  }
  // the check above waited on the provider: the screen may have gone since, and other rooms have opened
  if (client.ws.readyState !== client.ws.OPEN) return;
  const current = client.room;
  const replacesOwnRoom = current !== null && current.displays.length === 1 && current.host === client;
  if (rooms.size >= config.maxRooms && !replacesOwnRoom) {
    err(client, 'server_full', 'The game server is full right now. Try again in a few minutes.');
    return;
  }
  // one address holds a few rooms at most, so it takes many addresses to fill the relay
  if (roomsOpenedFrom(client.ip) >= config.maxRoomsPerAddress && !replacesOwnRoom) {
    err(
      client,
      'too_many_rooms',
      'Too many rooms are open from this network. Close one, or wait for one to end.',
    );
    return;
  }
  leave(client);
  client.name = message.name;
  client.kind = 'display';
  client.attach = null;
  client.player = message.pid;
  client.key = message.key;
  // hosting again keeps the code you had (phones' links and QR codes still work), unless someone else has it now
  const wanted = (message.code ?? '').toUpperCase();
  const isRoomCode = wanted.length === 4 && [...wanted].every((letter) => ROOM_ALPHABET.includes(letter));
  const room = new Room(isRoomCode && !rooms.has(wanted) ? wanted : newCode(), client);
  rooms.set(room.code, room);
  client.id = room.nextId++;
  room.resize(message.size);
  room.members.push(client);
  client.room = room;
  room.broadcastLobby();
}

/** the same phone or screen, on a new connection: from now on its messages are that client's, and only the new socket
 *  is heard (the old one may not have noticed it is dead yet) */
function takeOver(connection: Client, returning: Client): void {
  clearTimeout(returning.grace);
  returning.grace = undefined;
  stopCover(returning);
  const oldSocket = returning.ws;
  returning.ws = connection.ws;
  connection.alias = returning;
  if (oldSocket !== connection.ws) oldSocket.terminate();
}

/** the same phone, on a new connection: it keeps its slot, its screen and its pid (and so its direct link) */
function resumePhone(room: Room, connection: Client, phone: Client): void {
  takeOver(connection, phone);
  room.broadcastLobby();
}

/** The same screen, on a new connection: it keeps its seats (its own players' and its phones') and its phones stay
 *  attached. Mid-match it gets a new session like a late joiner and replays the match to catch up; the inputs it held
 *  but never got to the relay are empty, and it sends its slots again from a handover tick nobody has simulated yet. */
function resumeDisplay(room: Room, connection: Client, display: Client): void {
  takeOver(connection, display);
  room.broadcastLobby();
  const live = room.live;
  if (!live) return;
  const at = handoverTick(live);
  const held: number[] = [];
  room.claims.forEach((claim, slot) => {
    if (claim?.display !== display) return;
    held.push(slot);
    live.auth[slot].push({ from: at, c: display });
  });
  lateStart(room, display);
  // everything this screen was the authority for before `at` and never sent is empty: every screen gets it, this one too
  orphaned(room, display);
  for (const slot of held) {
    // a slot a bot covered has no inputs for those ticks: the screen's next ones start at the handover
    live.newest[slot] = Math.max(live.newest[slot], at - 1);
    live.m.schedule(slot, true, at);
    for (const other of room.displays)
      send(other, { t: 'hand', s: slot, human: true, at, mine: other === display });
  }
  advance(room);
}

async function onJoin(client: Client, message: MessageOf<'join'>): Promise<void> {
  // guessing codes: one address gets a few wrong tries a minute, and a connection that keeps missing is closed
  if (await exhausted(wrongCodesPerAddress, client.ip)) {
    err(
      client,
      'too_many_tries',
      'Too many tries. Wait a minute, then check the 4 letters on the big screen.',
    );
    return;
  }
  const room = rooms.get(message.room.toUpperCase().trim());
  if (!room) {
    err(
      client,
      'no_room',
      'No room with that code. Check the 4 letters on the big screen (the room may have closed).',
    );
    await allowed(wrongCodesPerAddress, client.ip);
    client.badJoins++;
    if (client.badJoins >= WRONG_CODES_PER_CONNECTION) client.ws.close(1008, 'too many wrong room codes');
    return;
  }
  const kind: Kind = message.as === 'phone' ? 'phone' : 'display';
  const key = message.key;
  if (key && !client.room) {
    const returning = room.members.find((member) => member.kind === kind && member.key === key);
    if (returning && kind === 'phone') {
      resumePhone(room, client, returning);
      return;
    }
    if (returning) {
      resumeDisplay(room, client, returning);
      return;
    }
  }
  if (room.members.length >= MAX_ROOM_MEMBERS) {
    err(
      client,
      'room_full',
      'That room is full (16 screens and phones). Ask someone to leave, or host a new room.',
    );
    return;
  }
  leave(client);
  client.name = message.name;
  client.kind = kind;
  client.key = key;
  client.player = message.pid;
  if (kind === 'display') {
    client.id = room.nextId++;
    client.attach = null;
  } else {
    client.id = 0;
    client.attach = room.displays.find((display) => display.id === message.display) ?? room.host;
  }
  room.members.push(client);
  client.room = room;
  room.broadcastLobby();
  // a screen joining mid-match rebuilds it from the input log, then watches
  if (kind === 'display' && room.live) lateStart(room, client);
}

function onClaim(client: Client, message: MessageOf<'claim'>): void {
  const room = client.room;
  if (!room) return;
  const slot = message.slot;
  if (slot < 0 || slot >= room.claims.length) return;
  const isDisplay = client.kind === 'display';
  const holder = room.claims[slot];
  if (holder && holder.by !== client) return;
  if (holder) {
    release(room, slot, false); // give it back
  } else {
    const name = isDisplay ? (message.name ?? client.name) : client.name;
    // one slot per phone, and per named player on a display: taking a new one moves them
    room.claims.forEach((claim, index) => {
      if (claim && claim.by === client && (!isDisplay || claim.name === name)) release(room, index, false);
    });
    const display = isDisplay ? client : (client.attach ?? room.host);
    take(room, slot, { by: client, name, display });
  }
  if (room.live) advance(room);
  room.broadcastLobby();
}

function onHat(client: Client, message: MessageOf<'hat'>): void {
  if (message.hat === client.hat) return;
  client.hat = message.hat;
  client.room?.broadcastLobby();
}

function onArrange(client: Client, message: MessageOf<'arrange'>): void {
  const room = client.room;
  if (!room || room.live) return;
  arrange(room, message.how);
  room.broadcastLobby();
}

function onSize(client: Client, message: MessageOf<'size'>): void {
  const room = client.room;
  if (!room || room.live) return;
  room.resize(message.size);
  room.broadcastLobby();
}

function onMap(client: Client, message: MessageOf<'map'>): void {
  const room = client.room;
  if (!room || room.live || !Object.hasOwn(MAPS, message.map)) return;
  room.map = message.map;
  room.broadcastLobby();
}

/** Any member sets the room's rules, like its map and size: rooms are groups of friends (docs/GDD.md §11). */
function onTune(client: Client, message: MessageOf<'tune'>): void {
  const room = client.room;
  if (!room || room.live) return;
  room.tune = cleanOverrides(message.tune);
  room.broadcastLobby();
}

function onStart(client: Client): void {
  const room = client.room;
  if (!room) return;
  // a stopping relay starts no match, a rematch included; one in play carries on as it is
  if (draining) {
    if (!room.live) refuseWhileStopping(client);
    return;
  }
  // no screen agrees with the relay's sim, so they may never see its win: a rematch replaces the match.
  // (One screen that disagrees is that screen's problem: its hash alone cannot end the match for the others.)
  const live = room.live;
  if (live?.desynced && room.displays.every((display) => live.bad.has(display))) {
    void saveMatch(live, room.code, 'desync');
    room.live = null;
  }
  if (!room.live) start(room);
}

function onInput(client: Client, message: MessageOf<'in'>): void {
  const room = client.room;
  const live = room?.live;
  if (!room || !live || client.kind !== 'display') return;
  const slot = message.s;
  const first = message.f;
  const masks = message.b;
  if (!live.auth[slot]) return;
  if (first < 1 || first > live.newest[slot] + 1 + 64) return;
  // screens stall a few ticks past the last confirmed one, so inputs far past the relay's own sim are not a
  // real match's
  if (first + masks.length > Math.max(live.m.s.tick, live.clock) + AHEAD) return;
  // keep only ticks this display is the authority for, and forward exactly those (in contiguous runs)
  let run: number[] = [];
  let runStart = 0;
  const forwardRun = () => {
    if (!run.length) return;
    for (const other of room.displays) {
      if (other !== client) send(other, { t: 'in', s: slot, f: runStart, b: run, a: message.a });
    }
    run = [];
  };
  masks.forEach((mask, offset) => {
    const tick = first + offset;
    const known = live.inp[slot][tick] !== undefined;
    if (known || authAt(live, slot, tick) !== client || !live.m.handovers.humanAt(slot, tick)) {
      forwardRun();
      return;
    }
    live.inp[slot][tick] = mask;
    live.newest[slot] = Math.max(live.newest[slot], tick);
    if (!run.length) runStart = tick;
    run.push(mask);
  });
  forwardRun();
  advance(room);
}

async function onClock(client: Client, message: MessageOf<'clk'>): Promise<void> {
  if (!client.room?.live || client.kind !== 'display') return;
  if (!(await allowed(clocksPerConnection, client.pid))) return;
  const room = client.room;
  const live = room?.live;
  if (!room || !live) return;
  live.clock = Math.max(live.clock, Math.min(message.f, live.m.s.tick + AHEAD));
  advance(room);
}

function onHash(client: Client, message: MessageOf<'hash'>): void {
  const room = client.room;
  if (!room?.live || client.kind !== 'display') return;
  check(room, message.tick, message.h, client);
}

async function onReport(client: Client, message: MessageOf<'report'>): Promise<void> {
  if (!client.room?.live) return;
  if (!(await allowed(reportsPerConnection, client.pid))) return;
  const room = client.room;
  const live = room?.live;
  if (!room || !live) return;
  const { note } = message;
  // a screen says when and for whom; a phone has no tick (the relay's own is used) and can only speak for its
  // own slot
  const now = live.m.s.tick;
  const tick = message.tick === undefined ? now : Math.max(0, Math.min(message.tick, now + AHEAD));
  const slot =
    client.kind === 'display'
      ? Math.max(-1, Math.min(message.slot, room.claims.length - 1))
      : room.claims.findIndex((claim) => claim?.by === client);
  const kind = message.kind ?? 'report';
  // the one marker of this report: logged here and sent to every screen, so all logs carry the same line
  live.m.log.push({ t: 'marker', tick, slot, kind, note });
  for (const display of room.displays) send(display, { t: 'report', tick, slot, kind, note });
  const id = `${timestamp()}-${room.code}-t${tick}`;
  // not awaited: this connection's inputs must not wait for the disk
  void saveLog('reports', id, live.m.ndjson()).then((file) => {
    // the note is the player's own words, and the id holds the room code: both stay in the report file
    if (file) log.info({ tick, kind, noteLength: note.length }, 'report saved');
    send(client, { t: 'saved', what: 'report', id });
  });
}

function onPad(client: Client, message: MessageOf<'p'>): void {
  const room = client.room;
  if (!room?.live || client.kind !== 'phone') return;
  const slot = room.claims.findIndex((claim) => claim?.by === client);
  const claim = room.claims[slot];
  if (claim) send(claim.display, { t: 'p', s: slot, b: message.b, n: message.n });
}

/** WebRTC offer/answer/candidates, only between a phone and the screen it is attached to */
function onSignal(client: Client, message: MessageOf<'sig'>, rawLength: number): void {
  const room = client.room;
  if (!room || rawLength > MAX_SIGNAL_LENGTH) return;
  if (client.kind === 'phone') {
    if (client.attach) send(client.attach, { t: 'sig', from: client.pid, d: message.d });
    return;
  }
  const phone = room.members.find(
    (member) => member.kind === 'phone' && member.pid === message.to && member.attach === client,
  );
  if (phone) send(phone, { t: 'sig', from: 0, d: message.d });
}

function onFeedback(client: Client, message: MessageOf<'fb'>): void {
  const room = client.room;
  if (!room || client.kind !== 'display') return;
  const claim = room.claims[message.s];
  if (!claim || claim.display !== client || claim.by.kind !== 'phone') return;
  const note = message.note ? { note: message.note } : {};
  send(claim.by, { t: 'fb', d: message.d, buzz: message.buzz, ...note });
}

/** One frame from a client: anything that is not a message the protocol knows (protocol-schema.ts) is dropped. */
async function onMessage(client: Client, raw: string, challenge: Challenge): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const result = c2sSchema.safeParse(parsed);
  if (!result.success) return;
  const message = result.data;
  switch (message.t) {
    case 'create':
      return onCreate(client, message, challenge);
    case 'join':
      return onJoin(client, message);
    case 'claim':
      return onClaim(client, message);
    case 'hat':
      return onHat(client, message);
    case 'arrange':
      return onArrange(client, message);
    case 'size':
      return onSize(client, message);
    case 'map':
      return onMap(client, message);
    case 'tune':
      return onTune(client, message);
    case 'start':
      return onStart(client);
    case 'in':
      return onInput(client, message);
    case 'clk':
      return onClock(client, message);
    case 'hash':
      return onHash(client, message);
    case 'report':
      return onReport(client, message);
    case 'p':
      return onPad(client, message);
    case 'sig':
      return onSignal(client, message, raw.length);
    case 'fb':
      return onFeedback(client, message);
    case 'leave':
      return leave(client);
  }
}

// ------------------------------------------------------------------ connections
/** a connection closed: a phone or screen that drops (Wi-Fi blip, network switch, screen lock, a laptop dozing) keeps
 *  its seat for a while so it can resume with its key; one without a key leaves now. (A deliberate leave sends 'leave'
 *  first.) */
function onClose(client: Client, socket: WebSocket): void {
  if (client.ws !== socket) return; // this connection was already replaced by a resumed one
  if (!client.key || !client.room) {
    leave(client);
    return;
  }
  clearTimeout(client.grace);
  client.grace = setTimeout(
    () => {
      if (client.ws !== socket) return;
      try {
        leave(client);
      } catch (error) {
        logDropped(error);
      }
    },
    client.kind === 'phone' ? PHONE_GRACE_MS : SCREEN_GRACE_MS,
  );
  if (client.kind !== 'display') return;
  clearTimeout(client.coverTimer);
  client.coverTimer = setTimeout(() => {
    if (client.ws !== socket) return;
    try {
      coverDisplay(client);
    } catch (error) {
      logDropped(error);
    }
  }, SCREEN_COVER_MS);
}

/** save every live match (the relay is stopping) */
export async function saveLiveMatches(): Promise<void> {
  const saves: Promise<void>[] = [];
  for (const room of rooms.values()) {
    if (room.live) saves.push(saveMatch(room.live, room.code, 'shutdown'));
  }
  await Promise.allSettled(saves);
}

/** matches being played right now */
function matchesInPlay(): number {
  let count = 0;
  for (const room of rooms.values()) {
    if (room.live) count++;
  }
  return count;
}

/** settings that were set but could not be used as they are: said once, when the relay starts */
function warnAboutSettings(): void {
  if (config.iceServersNotAList) {
    log.warn({ setting: 'ICE_SERVERS' }, 'setting is not a JSON array; the default STUN server is used');
  }
  if (config.iceServersDropped > 0) {
    log.warn(
      { setting: 'ICE_SERVERS', dropped: config.iceServersDropped },
      'entries that are not STUN or TURN servers were dropped',
    );
  }
  if (config.oldRetentionName) {
    log.warn(
      { setting: 'LOG_KEEP_DAYS', now: 'LOG_RETENTION_DAYS' },
      'setting has a new name; the old one still works',
    );
  }
}

export interface RelayOptions {
  /** overrides MSG_RATE for this server */
  msgRate?: number;
  /** who is signed in: guests only until madtsuki.com issues sessions */
  identity?: IdentityProvider;
  /** the check that a person is hosting: from the settings unless a test stands in */
  challenge?: Challenge;
}

export interface RunningRelay {
  port: number;
  /** stop now: every connection is cut */
  close(): Promise<void>;
  /** Stop taking new rooms and matches, wait up to `graceMs` for the matches in play to finish, save the ones
   *  still running, then close. What a deploy does, so a restart does not cut a match that is about to end. */
  drain(graceMs: number): Promise<void>;
}

/** Start the relay on `port` (0: any free port). */
export function startRelay(port = config.port, options: RelayOptions = {}): Promise<RunningRelay> {
  const identity = options.identity ?? guestsOnly;
  const challenge = options.challenge ?? createChallenge(config.kit, rootLog);
  const messagesPerConnection = messageLimiter(options.msgRate ?? config.messageRate);
  const runtime = watchRuntime();
  // Hand-rolled: how many connections each address has open right now is a gauge, not a rate, so the rate
  // limiter does not fit; it is a Map of counts.
  const openPerAddress = new Map<string, number>();
  const answeredPing = new WeakSet<WebSocket>();

  const site = createSite({
    identity,
    challenge,
    runtime,
    notReady: () => (draining ? 'draining' : null),
    vars: () => ({ rooms: rooms.size, connections: sockets.clients.size, matchesInPlay: matchesInPlay() }),
  });
  const server = createServer(getRequestListener(site.fetch));
  const sockets = new WebSocketServer({ server, path: '/ws', maxPayload: 64 << 10 });
  sockets.on('error', (error) => log.warn({ err: error }, 'websocket server error'));

  const observeRooms = (result: { observe(value: number): void }): void => result.observe(rooms.size);
  const observeConnections = (result: { observe(value: number): void }): void =>
    result.observe(sockets.clients.size);
  roomGauge.addCallback(observeRooms);
  connectionGauge.addCallback(observeConnections);

  const onConnection = (socket: WebSocket, request: IncomingMessage) => {
    // without a listener, a bad or oversized frame's 'error' would be an uncaught exception
    socket.on('error', () => socket.terminate());
    const address = addressOf(request);
    const openHere = openPerAddress.get(address) ?? 0;
    if (sockets.clients.size > config.maxConnections || openHere >= config.maxConnectionsPerAddress) {
      // no `err` message goes with this close, but it is the same refusal as a full relay's
      refusals.add(1, { code: 'server_full' });
      socket.close(1013, 'the game server is full');
      return;
    }
    openPerAddress.set(address, openHere + 1);
    answeredPing.add(socket);
    socket.on('pong', () => {
      answeredPing.add(socket);
      onPong(socket);
    });
    // measured at once, so a match started seconds after joining already knows this connection's lag
    sendPing(socket);
    const connection: Client = {
      ws: socket,
      name: 'Player',
      room: null,
      kind: 'display',
      id: 0,
      pid: nextPid++,
      attach: null,
      ip: address,
      badJoins: 0,
      account: null,
    };
    // a guest plays at once; an account, when there is one, is attached as soon as it is known
    void identity.identify(headersOf(request)).then(
      (who) => {
        connection.account = who?.id ?? null;
      },
      () => undefined,
    );
    // one connection's messages are handled in the order they came, even when a handler waits for a limiter
    let queue: Promise<void> = Promise.resolve();
    const inOrder = (task: () => void | Promise<void>) => {
      queue = queue.then(task).catch(logDropped);
    };
    let flooding = false;
    socket.on('message', (data) => {
      inOrder(async () => {
        if (flooding) return;
        // a connection that sends far more than any screen does is closed: dropping single messages would
        // stall its match instead
        if (!(await allowed(messagesPerConnection, connection.pid))) {
          flooding = true;
          socket.close(1008, 'too many messages');
          socket.terminate();
          return;
        }
        await onMessage(connection.alias ?? connection, data.toString(), challenge);
      });
    });
    socket.on('close', () => {
      inOrder(() => {
        const remaining = (openPerAddress.get(address) ?? 1) - 1;
        if (remaining > 0) openPerAddress.set(address, remaining);
        else openPerAddress.delete(address);
        forget(connection.pid, messagesPerConnection, clocksPerConnection, reportsPerConnection);
        onClose(connection.alias ?? connection, socket);
      });
    });
  };
  sockets.on('connection', onConnection);

  // a connection that died without a close (a phone out of range, a laptop lid) answers no ping: it is dropped,
  // so its room can close. (ws has no built-in liveness check; this is the pattern its README gives.)
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!answeredPing.has(socket)) {
        socket.terminate();
        continue;
      }
      answeredPing.delete(socket);
      sendPing(socket);
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const close = async (): Promise<void> => {
    clearInterval(heartbeat);
    roomGauge.removeCallback(observeRooms);
    connectionGauge.removeCallback(observeConnections);
    runtime.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await new Promise<void>((closed) => {
      server.close(() => closed());
    });
    // what is buffered is sent before the process leaves
    await telemetry.shutdown();
  };

  const drain = async (graceMs: number): Promise<void> => {
    draining = true;
    const until = Date.now() + graceMs;
    log.info({ matchesInPlay: matchesInPlay() }, 'draining');
    while (matchesInPlay() > 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
    }
    if (matchesInPlay() > 0) {
      log.warn({ matchesInPlay: matchesInPlay() }, 'stopping with matches still in play');
    }
    await saveLiveMatches();
    await close();
  };

  return new Promise<RunningRelay>((started, failed) => {
    // a port that is taken: the caller hears of it, instead of an 'error' nobody listens for
    server.once('error', failed);
    server.listen(port, () => {
      const bound = server.address();
      const actualPort = typeof bound === 'object' && bound ? bound.port : port;
      warnAboutSettings();
      log.info(
        {
          port: actualPort,
          commit: config.kit.commit,
          telemetry: telemetry.enabled,
          site: config.serveStatic,
          lan: config.lanAddress !== '',
        },
        'listening',
      );
      started({ port: actualPort, close, drain });
    });
  });
}

if (process.argv[1] && /relay\.(ts|js|mjs)$/.test(process.argv[1])) {
  void startRelay().then(
    (relay) => {
      // docker stop / Ctrl-C: readiness goes, the matches in play get their grace, the rest are saved
      stopOnSignal({
        log,
        graceMs: config.kit.shutdownGraceMs,
        stop: (graceMs) => relay.drain(graceMs),
      });
    },
    (error: unknown) => {
      // nothing is listening, and the logger may be what failed: one plain line, then leave
      process.stderr.write(`could not start: ${error instanceof Error ? error.message : 'unknown'}\n`);
      process.exit(1);
    },
  );
}
