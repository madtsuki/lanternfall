// Lanternfall relay (AGENTS.md §2): rooms, input relay, canonical log, checksum verification, log + report uploads.
// The relay runs the same sim headless: once every human input for a tick is in, it steps its own Match,
// so its log is the canonical one and it can tell which peer desynced.
// It also serves the built web app (dist/) on the same port, so one process (or one Docker image) runs the whole game.
//   npm run relay            (PORT=8787 LOG_DIR=./logs LOG_MAX_MB=1024 LOG_KEEP_DAYS=30 STATIC_DIR=dist LAN_HOST=<this machine's LAN address>)
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { randomInt, randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocketServer, WebSocket } from 'ws';
import { Match, lineup, SlotSpec, simBuild } from '../../src/net/match';
import { C2S, S2C, Kind, LobbySlot, IceServer, PHONE_GRACE_MS, Past, DEFAULT_DELAY, HANDOVER_MARGIN, ROOM_ALPHABET, PROTOCOL } from '../../src/net/protocol';
import type { Team } from '../../src/sim/sim';
import { ALL_BITS } from '../../src/sim/bits';
import { MAPS, DEFAULT_MAP } from '../../src/sim/world';
import { prune } from './retention';
import { DEFAULT_ICE } from '../../src/net/p2p';
import { APP_VERSION, GIT_COMMIT } from '../../src/version';

const PORT = Number(process.env.PORT ?? 8787);
const LOG_DIR = process.env.LOG_DIR ?? 'logs';
const MAX_UPLOAD = 4 << 20;
/** the built web app to serve; empty when there is none (dev: vite serves the pages) */
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? 'dist');
const SERVE_STATIC = existsSync(join(STATIC_DIR, 'index.html'));
/** this machine's address on the local network, so a party screen opened at localhost can show phones a QR code they can reach.
 *  LAN_HOST overrides it; inside a container the detected address is the container's own, which phones cannot reach, so it is left out. */
const LAN = process.env.LAN_HOST || (existsSync('/.dockerenv') ? '' : (() => {
  const all = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
  return all.find((a) => /^(192\.168|10)\./.test(a)) ?? all.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ?? all[0] ?? '';
})());
/** STUN/TURN servers phones and screens use to open a direct WebRTC link (docs/GDD.md §12). ICE_SERVERS is a JSON array
 *  of RTCIceServer; '[]' keeps links to host candidates (same Wi-Fi only). */
const ICE: IceServer[] = (() => {
  try { const v = JSON.parse(process.env.ICE_SERVERS ?? 'null'); if (Array.isArray(v)) return v as IceServer[]; } catch { console.warn('[relay] ICE_SERVERS is not a JSON array; using the default STUN server'); }
  return DEFAULT_ICE;
})();
/** false when the log folder can't be written (e.g. a volume mounted read-only or owned by another user): the game still runs */
let LOGS_OK = true;
try { for (const d of ['', 'matches', 'reports', 'uploads']) mkdirSync(join(LOG_DIR, d), { recursive: true }); }
catch (e) { LOGS_OK = false; console.warn(`[relay] cannot write logs to ${LOG_DIR} (${(e as Error).message}); running without saving match logs`); }
/** write one log file; a failure is reported, never fatal */
function saveLog(file: string, text: string): boolean {
  if (!LOGS_OK) return false;
  try { writeFileSync(file, text); return true; } catch (e) { console.warn(`[relay] could not save ${file}: ${(e as Error).message}`); return false; }
}
/** logs older than LOG_KEEP_DAYS go, then the oldest until all of them fit in LOG_MAX_MB; checked at start and after writes, at most once a minute */
const RETAIN = { maxBytes: Number(process.env.LOG_MAX_MB ?? 1024) * (1 << 20), maxAgeMs: Number(process.env.LOG_KEEP_DAYS ?? 30) * 86_400_000 };
let pruned = 0;
function retain(force = false) {
  if (!force && Date.now() - pruned < 60_000) return;
  pruned = Date.now();
  if (!LOGS_OK) return;
  const r = prune(['matches', 'reports', 'uploads'].map((d) => join(LOG_DIR, d)), RETAIN);
  if (r.files) console.log(`[relay] pruned ${r.files} old logs (${(r.bytes / (1 << 20)).toFixed(1)} MB)`);
}
retain(true);

/** `id`: a display's number in its room; `pid`: unique per connection, names a phone in WebRTC signaling */
interface Client {
  ws: WebSocket; name: string; room: Room | null; kind: Kind; id: number; pid: number; attach: Client | null;
  /** a phone's secret: a new connection that names it takes this client over (same slot, same pid) */
  key?: string;
  /** set on a new connection that resumed a phone: its messages are that phone's */
  alias?: Client;
  /** a phone whose connection dropped leaves when this fires, unless it resumes first */
  grace?: ReturnType<typeof setTimeout>;
  /** the wardrobe hat this device's players wear (cosmetic: only shown in the lobby's slots) */
  hat?: string;
}
let nextPid = 1;
/** who plays a slot: `by` claimed it (a display's own player, or a phone); `display` runs its input */
interface Claim { by: Client; name: string; display: Client }
interface Live {
  m: Match; inp: number[][]; newest: number[];
  /** per slot, which display sends its input from which tick on (null = a bot) */
  auth: { from: number; c: Client | null }[][];
  clock: number; hashes: Map<number, string>; pending: Map<number, string[]>; desynced: boolean; saved: boolean;
}

class Room {
  size = 3;
  map = DEFAULT_MAP;
  claims: (Claim | null)[] = [];
  members: Client[] = [];
  live: Live | null = null;
  nextId = 1;
  constructor(readonly code: string, public host: Client) { this.resize(3); }

  get displays(): Client[] { return this.members.filter((m) => m.kind === 'display'); }
  layout(): { team: Team; role: 'matriarch' | 'glimmer' }[] {
    const out: { team: Team; role: 'matriarch' | 'glimmer' }[] = [];
    for (const team of [0, 1] as Team[]) { out.push({ team, role: 'matriarch' }); for (let i = 1; i < this.size; i++) out.push({ team, role: 'glimmer' }); }
    return out; // same order as lineup(): slot index in the lobby == slot index in the match
  }
  resize(size: number) {
    this.size = Math.max(2, Math.min(5, size | 0));
    const old = this.claims; const lay = this.layout();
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
        return k ? { ...l, owner: k.name, display: k.display.id, phone: k.by.kind === 'phone', mine: k.by === c, ...(k.by.kind === 'phone' ? { pid: k.by.pid } : {}), ...(k.by.hat ? { hat: k.by.hat } : {}) } : { ...l };
      });
      send(c, {
        t: 'room', code: this.code, host: c === this.host, size: this.size, map: this.map, slots,
        players: this.members.filter((m) => m.kind === 'phone').map((m) => m.name),
        displays: displays.map((d) => ({ id: d.id, label: d.name, me: d === c, host: d === this.host })),
        me: { kind: c.kind, display: c.kind === 'display' ? c.id : c.attach?.id ?? 0 },
        playing: !!this.live, lan: LAN, ice: ICE, sim: simBuild(),
      });
    }
  }
}

const rooms = new Map<string, Room>();
const send = (c: Client, m: S2C) => { if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(m)); };
const err = (c: Client, msg: string) => send(c, { t: 'err', msg });
const newCode = () => { let s = ''; do { s = Array.from({ length: 4 }, () => ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)]).join(''); } while (rooms.has(s)); return s; };
const cleanName = (n: unknown) => String(n ?? '').replace(/[^\p{L}\p{N} _.'-]/gu, '').trim().slice(0, 16) || 'Player';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const authAt = (L: Live, s: number, t: number) => { let c: Client | null = null; for (const a of L.auth[s]) if (a.from <= t) c = a.c; return c; };

/** a tick no display has simulated yet: every display applies the handover there */
function handoverTick(L: Live): number { return Math.max(L.clock, L.m.s.tick, ...L.newest) + HANDOVER_MARGIN; }

/** a free slot gets a player: before the match, or mid-match (taking over its bot) */
function take(r: Room, i: number, k: Claim) {
  r.claims[i] = k;
  const L = r.live; if (!L) return;
  const at = handoverTick(L);
  L.m.schedule(i, true, at, k.name);
  L.auth[i].push({ from: at, c: k.display });
  L.newest[i] = Math.max(L.newest[i], at - 1);
  for (const d of r.displays) send(d, { t: 'hand', s: i, human: true, at, mine: d === k.display, name: k.name });
}

/** a player gives a slot back (or leaves): before the match it is just free; mid-match its bot takes over */
function release(r: Room, i: number, displayGone: boolean) {
  const k = r.claims[i]; if (!k) return;
  r.claims[i] = null;
  const L = r.live; if (!L) return;
  const at = handoverTick(L);
  L.m.schedule(i, false, at);
  L.auth[i].push({ from: at, c: null });
  for (const d of r.displays) send(d, { t: 'hand', s: i, human: false, at, mine: false });
  for (const m of r.members) send(m, { t: 'drop', slot: i, name: k.name });
  if (displayGone && L.newest[i] < at - 1) { // nobody is left to send its last inputs: they are empty
    const f = L.newest[i] + 1, b = new Array(at - f).fill(0);
    for (let x = 0; x < b.length; x++) if (L.inp[i][f + x] === undefined) L.inp[i][f + x] = 0;
    L.newest[i] = at - 1;
    for (const d of r.displays) send(d, { t: 'in', s: i, f, b });
  }
}

function leave(c: Client) {
  clearTimeout(c.grace); c.grace = undefined;
  const r = c.room; if (!r) return;
  c.room = null;
  r.members = r.members.filter((m) => m !== c);
  if (c.kind === 'display') {
    r.claims.forEach((k, i) => { if (k && k.display === c) release(r, i, true); });
    const left = r.displays;
    if (!left.length) {
      for (const m of r.members) { m.room = null; err(m, 'The last screen left, so the room closed.'); }
      saveMatch(r, 'abandoned'); rooms.delete(r.code); return;
    }
    if (r.host === c) r.host = left[0];
    for (const m of r.members) if (m.attach === c) m.attach = r.host;
  } else {
    r.claims.forEach((k, i) => { if (k && k.by === c) release(r, i, false); });
  }
  if (r.live) advance(r);
  r.broadcastLobby();
}

function start(r: Room) {
  const seed = randomInt(1, 2 ** 31);
  const slots: SlotSpec[] = lineup(seed, r.size, [], ['silver', 'silver']);
  // a claimed slot keeps its bot's name and tier: that bot takes over if the player leaves
  r.claims.forEach((k, i) => { if (k) slots[i] = { ...slots[i], kind: 'human', device: k.by.kind === 'phone' ? 'phone' : 'net' }; });
  const m = Match.create(seed, slots, 'relay', r.map);
  m.header.created = new Date().toISOString();
  r.live = {
    m, inp: slots.map(() => []), newest: slots.map(() => 0), auth: r.claims.map((k) => [{ from: 1, c: k?.display ?? null }]),
    clock: 0, hashes: new Map(), pending: new Map(), desynced: false, saved: false,
  };
  // one screen (a TV with phones, or a laptop alone): nobody to roll back against, so input delay only adds latency
  const delay = r.displays.length === 1 ? 0 : DEFAULT_DELAY;
  for (const d of r.displays) send(d, { t: 'start', header: m.header, mine: r.claims.flatMap((k, i) => k?.display === d ? [i] : []), delay });
  r.broadcastLobby();
}

/** a screen joins a running match: it gets the header, every handover and every human input the relay holds, and replays
 *  them to catch up. From then on it gets every 'in' like the others; it holds no slots until it claims one. */
function lateStart(r: Room, d: Client) {
  const L = r.live!; const { m } = L;
  const runs = L.inp.map((inp) => {
    const out: [number, number, number][] = [];
    for (let t = 1; t < inp.length; t++) {
      const b = inp[t]; if (b === undefined) continue;
      const last = out[out.length - 1];
      if (last && last[0] + last[1] === t && last[2] === b) last[1]++; else out.push([t, 1, b]);
    }
    return out;
  });
  const past: Past = { hand: m.handovers.all.map((h) => ({ ...h })), runs, at: Math.max(L.clock, m.s.tick, ...L.newest) };
  send(d, { t: 'start', header: m.header, mine: [], delay: DEFAULT_DELAY, past });
}

/** between matches: swap the teams (each player keeps their role), or shuffle every player into random slots */
function arrange(r: Room, how: 'swap' | 'shuffle') {
  const n = r.size, old = r.claims;
  if (how === 'swap') { r.claims = old.map((_, i) => old[i < n ? i + n : i - n]); return; }
  const next = [...old];
  for (let i = next.length - 1; i > 0; i--) { const j = randomInt(i + 1); [next[i], next[j]] = [next[j], next[i]]; }
  r.claims = next;
}

/** step the canonical match as far as every human input allows (and, with no humans, as far as the displays are) */
function advance(r: Room) {
  const L = r.live!; const { m } = L;
  const horizon = Math.max(L.clock, ...L.newest);
  while (m.s.winner < 0) {
    const t = m.s.tick + 1;
    if (t > horizon) break;
    if (m.header.slots.some((_, i) => m.handovers.humanAt(i, t) && L.inp[i][t] === undefined)) break;
    m.tick((slot) => L.inp[slot][t] ?? 0);
    const last = m.log[m.log.length - 1];
    if (last.t === 'hash') { L.hashes.set(last.tick, last.h); L.hashes.delete(last.tick - 60 * 30); for (const h of L.pending.get(last.tick) ?? []) check(r, last.tick, h); L.pending.delete(last.tick); }
  }
  if (m.s.winner >= 0 && !L.saved) {
    saveMatch(r, 'end');
    r.live = null; // back to the lobby: same room, same claims, ready for a rematch
    r.broadcastLobby();
  }
}

/** compare a peer's hash with the relay's own; peers can run ahead of the relay, so park early ones */
function check(r: Room, tick: number, h: string) {
  const L = r.live!;
  const mine = L.hashes.get(tick);
  if (mine === undefined) { if (tick > L.m.s.tick) L.pending.set(tick, [...(L.pending.get(tick) ?? []), h]); return; }
  if (mine !== h && !L.desynced) {
    L.desynced = true;
    L.m.log.push({ t: 'marker', tick, slot: -1, kind: 'desync', note: `a peer's hash ${h} differs from the relay's ${mine} at tick ${tick}` });
    for (const c of r.members) send(c, { t: 'desync', tick });
  }
}

function saveMatch(r: Room, why: string) {
  const L = r.live; if (!L || L.saved) return;
  L.saved = true;
  const file = join(LOG_DIR, 'matches', `${stamp()}-${r.code}-${why}.ndjson`);
  if (!saveLog(file, L.m.ndjson())) return;
  retain();
  console.log(`[relay] saved ${file} (tick ${L.m.s.tick})`);
}

function onMessage(c: Client, raw: string) {
  let m: C2S;
  try { m = JSON.parse(raw) as C2S; } catch { return; }
  const r = c.room;
  const display = c.kind === 'display';
  switch (m.t) {
    case 'create': {
      leave(c); c.name = cleanName(m.name); c.kind = 'display'; c.attach = null;
      // hosting again keeps the code you had (phones' links and QR codes still work), unless someone else has it now
      const want = String(m.code ?? '').toUpperCase();
      const code = want.length === 4 && [...want].every((ch) => ROOM_ALPHABET.includes(ch)) && !rooms.has(want) ? want : newCode();
      const room = new Room(code, c); rooms.set(room.code, room);
      c.id = room.nextId++;
      room.resize(m.size); room.members.push(c); c.room = room; room.broadcastLobby(); return;
    }
    case 'join': {
      const room = rooms.get(String(m.room ?? '').toUpperCase().trim());
      if (!room) return err(c, 'No room with that code. Check the 4 letters on the big screen (the room may have closed).');
      const key = m.as === 'phone' && typeof m.key === 'string' && m.key.length >= 16 && m.key.length <= 64 ? m.key : undefined;
      const back = key && !c.room ? room.members.find((x) => x.kind === 'phone' && x.key === key) : undefined;
      if (back) { // the same phone, on a new connection: it keeps its slot, its screen and its pid (and so its direct link)
        clearTimeout(back.grace); back.grace = undefined;
        const old = back.ws; back.ws = c.ws; c.alias = back;
        if (old !== c.ws) old.terminate();
        room.broadcastLobby(); return;
      }
      const kind: Kind = m.as === 'phone' ? 'phone' : 'display';
      if (room.members.length >= 16) return err(c, 'That room is full (16 screens and phones). Ask someone to leave, or host a new room.');
      leave(c); c.name = cleanName(m.name); c.kind = kind; c.key = key;
      if (kind === 'display') { c.id = room.nextId++; c.attach = null; }
      else { c.id = 0; c.attach = room.displays.find((d) => d.id === m.display) ?? room.host; }
      room.members.push(c); c.room = room; room.broadcastLobby();
      if (kind === 'display' && room.live) lateStart(room, c); // a screen joining mid-match rebuilds it from the input log, then watches
      return;
    }
    case 'claim': {
      if (!r) return;
      const i = m.slot | 0; if (i < 0 || i >= r.claims.length) return;
      const k = r.claims[i];
      if (k) { if (k.by === c) { release(r, i, false); if (r.live) advance(r); r.broadcastLobby(); } return; } // give it back
      const name = display ? cleanName(m.name ?? c.name) : c.name;
      // one slot per phone, and per named player on a display: taking a new one moves them
      r.claims.forEach((x, j) => { if (x && x.by === c && (!display || x.name === name)) release(r, j, false); });
      const host = display ? c : c.attach ?? r.host;
      take(r, i, { by: c, name, display: host });
      if (r.live) advance(r);
      r.broadcastLobby(); return;
    }
    case 'hat': {
      const h = typeof m.hat === 'string' && /^[a-z]{1,16}$/.test(m.hat) ? m.hat : undefined;
      if (h === c.hat) return;
      c.hat = h; r?.broadcastLobby(); return;
    }
    case 'arrange': if (r && !r.live && (m.how === 'swap' || m.how === 'shuffle')) { arrange(r, m.how); r.broadcastLobby(); } return;
    case 'size': if (r && !r.live) { r.resize(m.size); r.broadcastLobby(); } return;
    case 'map': if (r && !r.live && typeof m.map === 'string' && MAPS[m.map]) { r.map = m.map; r.broadcastLobby(); } return;
    case 'start': {
      if (!r) return;
      if (r.live?.desynced) { saveMatch(r, 'desync'); r.live = null; } // its relay sim disagrees, so it may never see the win: a rematch replaces it
      if (!r.live) start(r);
      return;
    }
    case 'in': {
      const L = r?.live; if (!L || !display) return;
      const s = m.s | 0;
      if (!L.auth[s] || !Array.isArray(m.b) || m.b.length > 64) return;
      const f = m.f | 0; if (f < 1 || f > L.newest[s] + 1 + 64) return;
      const b = m.b.map((x) => (x | 0) & ALL_BITS);
      // keep only ticks this display is the authority for, and forward exactly those (in contiguous runs)
      let run: number[] = [], runF = 0;
      const flush = () => { if (run.length) for (const o of r!.displays) if (o !== c) send(o, { t: 'in', s, f: runF, b: run, a: typeof m.a === 'number' ? m.a : undefined }); run = []; };
      for (let k = 0; k < b.length; k++) {
        const t = f + k;
        if (L.inp[s][t] !== undefined || authAt(L, s, t) !== c || !L.m.handovers.humanAt(s, t)) { flush(); continue; }
        L.inp[s][t] = b[k]; L.newest[s] = Math.max(L.newest[s], t);
        if (!run.length) runF = t;
        run.push(b[k]);
      }
      flush();
      advance(r!);
      return;
    }
    case 'clk': { const L = r?.live; if (L && display && Number.isInteger(m.f)) { L.clock = Math.max(L.clock, Math.min(m.f, L.m.s.tick + 600)); advance(r!); } return; }
    case 'hash': { const L = r?.live; if (L && display && Number.isInteger(m.tick) && typeof m.h === 'string') check(r!, m.tick, m.h); return; }
    case 'report': {
      const L = r?.live; if (!L) return;
      const note = String(m.note ?? '').slice(0, 500);
      L.m.log.push({ t: 'marker', tick: m.tick | 0, slot: m.slot | 0, kind: 'report', note });
      const id = `${stamp()}-${r!.code}-t${m.tick | 0}`;
      if (saveLog(join(LOG_DIR, 'reports', `${id}.ndjson`), L.m.ndjson())) retain();
      console.log(`[relay] report ${id}: ${note}`);
      return send(c, { t: 'saved', what: 'report', id });
    }
    case 'p': { if (!r?.live || display) return; const s = r.claims.findIndex((k) => k?.by === c); if (s >= 0) send(r.claims[s]!.display, { t: 'p', s, b: (m.b | 0) & ALL_BITS, n: typeof m.n === 'number' ? m.n : undefined }); return; }
    case 'sig': { // WebRTC offer/answer/candidates, only between a phone and the screen it is attached to
      if (!r || raw.length > 16 << 10) return;
      if (!display) { if (c.attach) send(c.attach, { t: 'sig', from: c.pid, d: m.d }); return; }
      const p = r.members.find((x) => x.kind === 'phone' && x.pid === m.to && x.attach === c);
      if (p) send(p, { t: 'sig', from: 0, d: m.d });
      return;
    }
    case 'fb': { if (!r || !display) return; const k = r.claims[m.s | 0]; if (k && k.display === c && k.by.kind === 'phone') send(k.by, { t: 'fb', d: m.d, buzz: typeof m.buzz === 'number' ? m.buzz : undefined, ...(typeof m.note === 'string' && m.note ? { note: m.note.slice(0, 280) } : {}) }); return; }
    case 'leave': leave(c); return;
  }
}

// ------------------------------------------------------------------ HTTP: health + opt-in log uploads (AGENTS.md §6)
function cors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function http(req: IncomingMessage, res: ServerResponse) {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, version: APP_VERSION, commit: GIT_COMMIT, protocol: PROTOCOL, rooms: rooms.size })); return; }
  if (req.method === 'POST' && req.url === '/logs') {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', (d: Buffer) => { size += d.length; if (size > MAX_UPLOAD) { res.writeHead(413).end(); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      if (res.writableEnded) return;
      const text = Buffer.concat(chunks).toString('utf8');
      const first = text.slice(0, text.indexOf('\n'));
      try { if ((JSON.parse(first) as { t?: string }).t !== 'header') throw new Error(); } catch { res.writeHead(400).end('not a match log'); return; }
      const id = `${stamp()}-${randomBytes(3).toString('hex')}`;
      if (!saveLog(join(LOG_DIR, 'uploads', `${id}.ndjson`), text)) { res.writeHead(503).end('logs are not being kept'); return; }
      retain();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    });
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && SERVE_STATIC) { serveStatic(req, res); return; }
  res.writeHead(404).end();
}

// ------------------------------------------------------------------ HTTP: the built web app (dist/)
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};
const fileAt = (p: string) => { try { const st = statSync(p); return st.isFile() ? st : null; } catch { return null; } };
function serveStatic(req: IncomingMessage, res: ServerResponse) {
  let path: string;
  try { path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  let file = resolve(STATIC_DIR, '.' + path);
  if (file !== STATIC_DIR && !file.startsWith(STATIC_DIR + sep)) { res.writeHead(403).end(); return; }
  let st = fileAt(file) ?? fileAt(join(file, 'index.html'));
  if (st && !fileAt(file)) file = join(file, 'index.html');
  if (!st && !extname(path)) { file = join(STATIC_DIR, 'index.html'); st = fileAt(file); } // SPA fallback: unknown page paths get the game
  if (!st) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found'); return; }
  const hashed = path.startsWith('/assets/'); // vite's fingerprinted bundles never change under the same name
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}

export function startRelay(port = PORT) {
  const server = createServer(http);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 << 10 });
  wss.on('connection', (ws) => {
    const c: Client = { ws, name: 'Player', room: null, kind: 'display', id: 0, pid: nextPid++, attach: null };
    ws.on('message', (d) => onMessage(c.alias ?? c, d.toString()));
    ws.on('close', () => {
      const cl = c.alias ?? c;
      if (cl.ws !== ws) return; // this connection was already replaced by a resumed one
      // a phone that drops (Wi-Fi blip, network switch, screen lock) keeps its slot for a while; anything else leaves now
      if (cl.kind === 'phone' && cl.key && cl.room) { clearTimeout(cl.grace); cl.grace = setTimeout(() => { if (cl.ws === ws) leave(cl); }, PHONE_GRACE_MS); }
      else leave(cl);
    });
  });
  return new Promise<{ close: () => Promise<void>; port: number }>((resolve) => server.listen(port, () => {
    const addr = server.address(); const p = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[relay] lanternfall ${APP_VERSION} (${GIT_COMMIT}) listening on :${p} (ws /ws, POST /logs), logs in ${LOG_DIR}${SERVE_STATIC ? `, game at http://localhost:${p}/ from ${STATIC_DIR}` : ''}${LAN ? `, LAN ${LAN}` : ''}`);
    resolve({ port: p, close: () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => ok()); }) });
  }));
}

if (process.argv[1] && /relay\.(ts|js|mjs)$/.test(process.argv[1])) void startRelay();
