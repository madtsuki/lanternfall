// Lanternfall relay (AGENTS.md §2): rooms, input relay, canonical log, checksum verification, log + report uploads.
// The relay runs the same sim headless: once every human input for a tick is in, it steps its own Match,
// so its log is the canonical one and it can tell which peer desynced.
//   npm run relay            (PORT=8787 LOG_DIR=./logs)
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomInt, randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocketServer, WebSocket } from 'ws';
import { Match, lineup, SlotSpec } from '../../src/net/match';
import { C2S, S2C, LobbySlot, DEFAULT_DELAY, ROOM_ALPHABET, PROTOCOL } from '../../src/net/protocol';
import type { Team } from '../../src/sim/sim';

const PORT = Number(process.env.PORT ?? 8787);
const LOG_DIR = process.env.LOG_DIR ?? 'logs';
const MAX_UPLOAD = 4 << 20;
/** this machine's address on the local network, so a party screen opened at localhost can show phones a QR code they can reach */
const LAN = (() => {
  const all = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
  return all.find((a) => /^(192\.168|10)\./.test(a)) ?? all.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ?? all[0] ?? '';
})();
for (const d of ['', 'matches', 'reports', 'uploads']) mkdirSync(join(LOG_DIR, d), { recursive: true });

interface Client { ws: WebSocket; name: string; room: Room | null }
interface Live { m: Match; inp: number[][]; newest: number[]; owner: (Client | null)[]; dropped: boolean[]; hashes: Map<number, string>; pending: Map<number, string[]>; desynced: boolean; saved: boolean }

class Room {
  size = 3;
  claims: (Client | null)[] = [];
  members: Client[] = [];
  live: Live | null = null;
  /** party room: `host` is the screen, which runs the match; members are phones */
  party = false;
  playing = false;
  constructor(readonly code: string, public host: Client) { this.resize(3); }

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
    const keep = old.map((c, i) => ({ c, i })).filter((x) => x.c);
    const oldLay = Array.from({ length: old.length }, (_, i) => ({ team: (i < old.length / 2 ? 0 : 1) as Team, role: i % (old.length / 2) === 0 ? 'matriarch' : 'glimmer' }));
    for (const { c, i } of keep) {
      const want = oldLay[i];
      const j = lay.findIndex((l, k) => l.team === want.team && l.role === want.role && !this.claims[k]);
      if (j >= 0) this.claims[j] = c;
    }
  }
  broadcastLobby() {
    const lay = this.layout();
    for (const c of this.members) {
      const slots: LobbySlot[] = lay.map((l, i) => ({ ...l, owner: this.claims[i]?.name, mine: this.claims[i] === c }));
      const players = this.members.filter((m) => !(this.party && m === this.host)).map((m) => m.name);
      send(c, { t: 'room', code: this.code, host: c === this.host, size: this.size, slots, players, ...(this.party ? { party: true, playing: this.playing, lan: LAN } : {}) });
    }
  }
}

const rooms = new Map<string, Room>();
const send = (c: Client, m: S2C) => { if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(m)); };
const err = (c: Client, msg: string) => send(c, { t: 'err', msg });
const newCode = () => { let s = ''; do { s = Array.from({ length: 4 }, () => ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)]).join(''); } while (rooms.has(s)); return s; };
const cleanName = (n: unknown) => String(n ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16) || 'Player';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function leave(c: Client) {
  const r = c.room; if (!r) return;
  c.room = null;
  if (r.party && r.host === c) { // the screen is the match: without it the room is over
    for (const m of r.members) if (m !== c) { m.room = null; err(m, 'The screen closed the room.'); }
    rooms.delete(r.code); return;
  }
  r.members = r.members.filter((m) => m !== c);
  r.claims = r.claims.map((x) => x === c ? null : x);
  if (r.host === c && r.members.length) r.host = r.members[0];
  if (r.live) {
    const L = r.live;
    L.owner.forEach((o, i) => { if (o === c) { L.dropped[i] = true; L.owner[i] = null; for (const m of r.members) send(m, { t: 'drop', slot: i, name: c.name }); } });
    feedDropped(r);
  }
  if (!r.members.length) { saveMatch(r, 'abandoned'); rooms.delete(r.code); return; }
  if (!r.live) r.broadcastLobby();
}

function start(r: Room) {
  if (!r.claims.some(Boolean)) return err(r.host, 'Claim at least one slot first.');
  const seed = randomInt(1, 2 ** 31);
  const slots: SlotSpec[] = lineup(seed, r.size, [], ['silver', 'silver']);
  r.claims.forEach((c, i) => { if (c) slots[i] = { team: slots[i].team, role: slots[i].role, kind: 'human', device: 'net' }; });
  const m = Match.create(seed, slots, 'relay');
  m.header.created = new Date().toISOString();
  const n = slots.length;
  r.live = { m, inp: slots.map(() => []), newest: new Array(n).fill(0), owner: [...r.claims], dropped: new Array(n).fill(false), hashes: new Map(), pending: new Map(), desynced: false, saved: false };
  for (const c of r.members) send(c, { t: 'start', header: m.header, mine: r.claims.flatMap((x, i) => x === c ? [i] : []), delay: DEFAULT_DELAY });
}

/** a player who left keeps "sending" empty input, so nobody waits on them */
function feedDropped(r: Room) {
  const L = r.live!; const slots = L.m.header.slots;
  let target = 0;
  slots.forEach((s, i) => { if (s.kind === 'human' && !L.dropped[i]) target = Math.max(target, L.newest[i]); });
  slots.forEach((s, i) => {
    if (!L.dropped[i] || L.newest[i] >= target) return;
    const f = L.newest[i] + 1, b = new Array(target - L.newest[i]).fill(0);
    for (let k = 0; k < b.length; k++) L.inp[i][f + k] = 0;
    L.newest[i] = target;
    for (const m of r.members) send(m, { t: 'in', s: i, f, b });
  });
  advance(r);
}

/** step the canonical match as far as every human input allows */
function advance(r: Room) {
  const L = r.live!; const { m } = L; const slots = m.header.slots;
  while (m.s.winner < 0) {
    const t = m.s.tick + 1;
    if (slots.some((s, i) => s.kind === 'human' && L.inp[i][t] === undefined)) break;
    m.tick((slot) => L.inp[slot][t]);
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
  writeFileSync(file, L.m.ndjson());
  console.log(`[relay] saved ${file} (tick ${L.m.s.tick})`);
}

function onMessage(c: Client, raw: string) {
  let m: C2S;
  try { m = JSON.parse(raw) as C2S; } catch { return; }
  const r = c.room;
  switch (m.t) {
    case 'create': {
      leave(c); c.name = cleanName(m.name);
      const room = new Room(newCode(), c); rooms.set(room.code, room);
      room.resize(m.size); room.members.push(c); c.room = room; room.broadcastLobby(); return;
    }
    case 'screen': {
      leave(c); c.name = 'Screen';
      const room = new Room(newCode(), c); room.party = true; rooms.set(room.code, room);
      room.resize(m.size); room.members.push(c); c.room = room; room.broadcastLobby(); return;
    }
    case 'join': {
      const room = rooms.get(String(m.room ?? '').toUpperCase().trim());
      if (!room) return err(c, 'No room with that code.');
      if (room.live) return err(c, 'That match has already started.');
      if (room.members.length >= (room.party ? 11 : 10)) return err(c, 'That room is full.');
      leave(c); c.name = cleanName(m.name);
      room.members.push(c); c.room = room; room.broadcastLobby(); return;
    }
    case 'claim': {
      if (!r || r.live || (r.party && r.host === c)) return; // party phones may take over a bot mid-match
      const i = m.slot | 0; if (i < 0 || i >= r.claims.length) return;
      if (r.claims[i] === c) r.claims[i] = null;
      else if (!r.claims[i]) { r.claims = r.claims.map((x) => x === c ? null : x); r.claims[i] = c; } // one slot per browser for now
      r.broadcastLobby(); return;
    }
    case 'size': if (r && !r.live && !r.playing && (r.host === c || r.party)) { r.resize(m.size); r.broadcastLobby(); } return;
    case 'start':
      if (r?.party) { // any phone can start; the screen runs the match
        if (r.playing) return;
        if (!r.claims.some(Boolean)) return err(c, 'Take a slot first.');
        r.playing = true; send(r.host, { t: 'go' }); r.broadcastLobby(); return;
      }
      if (r && !r.live && r.host === c) start(r); return;
    case 'p': { if (!r?.party || !r.playing) return; const s = r.claims.indexOf(c); if (s >= 0) send(r.host, { t: 'p', s, b: (m.b | 0) & 0xff }); return; }
    case 'fb': { if (!r?.party || r.host !== c) return; const o = r.claims[m.s | 0]; if (o) send(o, { t: 'fb', d: m.d, buzz: typeof m.buzz === 'number' ? m.buzz : undefined }); return; }
    case 'over': if (r?.party && r.host === c && r.playing) { r.playing = false; r.broadcastLobby(); } return;
    case 'in': {
      const L = r?.live; if (!L) return;
      const s = m.s | 0;
      if (L.owner[s] !== c || !Array.isArray(m.b) || m.b.length > 64) return;
      const f = m.f | 0; if (f < 1 || f > L.newest[s] + 1 + 64) return;
      const b = m.b.map((x) => (x | 0) & 0xff);
      for (let k = 0; k < b.length; k++) if (L.inp[s][f + k] === undefined) { L.inp[s][f + k] = b[k]; L.newest[s] = Math.max(L.newest[s], f + k); }
      for (const o of r!.members) if (o !== c) send(o, { t: 'in', s, f, b, a: typeof m.a === 'number' ? m.a : undefined });
      feedDropped(r!);
      return;
    }
    case 'hash': { const L = r?.live; if (L && Number.isInteger(m.tick) && typeof m.h === 'string') check(r!, m.tick, m.h); return; }
    case 'report': {
      const L = r?.live; if (!L) return;
      const note = String(m.note ?? '').slice(0, 500);
      L.m.log.push({ t: 'marker', tick: m.tick | 0, slot: m.slot | 0, kind: 'report', note });
      const id = `${stamp()}-${r!.code}-t${m.tick | 0}`;
      writeFileSync(join(LOG_DIR, 'reports', `${id}.ndjson`), L.m.ndjson());
      console.log(`[relay] report ${id}: ${note}`);
      return send(c, { t: 'saved', what: 'report', id });
    }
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
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, protocol: PROTOCOL, rooms: rooms.size })); return; }
  if (req.method === 'POST' && req.url === '/logs') {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', (d: Buffer) => { size += d.length; if (size > MAX_UPLOAD) { res.writeHead(413).end(); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      if (res.writableEnded) return;
      const text = Buffer.concat(chunks).toString('utf8');
      const first = text.slice(0, text.indexOf('\n'));
      try { if ((JSON.parse(first) as { t?: string }).t !== 'header') throw new Error(); } catch { res.writeHead(400).end('not a match log'); return; }
      const id = `${stamp()}-${randomBytes(3).toString('hex')}`;
      writeFileSync(join(LOG_DIR, 'uploads', `${id}.ndjson`), text);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    });
    return;
  }
  res.writeHead(404).end();
}

export function startRelay(port = PORT) {
  const server = createServer(http);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 << 10 });
  wss.on('connection', (ws) => {
    const c: Client = { ws, name: 'Player', room: null };
    ws.on('message', (d) => onMessage(c, d.toString()));
    ws.on('close', () => leave(c));
  });
  return new Promise<{ close: () => Promise<void>; port: number }>((resolve) => server.listen(port, () => {
    const addr = server.address(); const p = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[relay] listening on :${p} (ws /ws, POST /logs), logs in ${LOG_DIR}`);
    resolve({ port: p, close: () => new Promise((ok) => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => ok()); }) });
  }));
}

if (process.argv[1] && /relay\.(ts|js|mjs)$/.test(process.argv[1])) void startRelay();
