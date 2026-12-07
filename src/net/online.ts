// Client side of the relay: room state, plus a RollbackSession once a match starts on this display.
// Uses the standard WebSocket, so it runs in browsers and in Node 22+ (tests, agents).
// The same class serves displays (which run the match) and phones (which only send buttons).
import { RollbackSession } from './rollback';
import type { C2S, S2C, PadView, Kind } from './protocol';

export type RoomMsg = Extract<S2C, { t: 'room' }>;

export class NetClient {
  private ws: WebSocket;
  private queue: string[] = [];
  room: RoomMsg | null = null;
  session: RollbackSession | null = null;
  closed = false;
  onRoom: (r: RoomMsg) => void = () => {};
  /** a match starts on this display; `late`: it was already running, and the session must catch up (RollbackSession.behind) */
  onStart: (s: RollbackSession, mine: number[], late: boolean) => void = () => {};
  /** display: a slot changes hands mid-match (already scheduled on the session) */
  onHand: (slot: number, human: boolean, mine: boolean, name?: string) => void = () => {};
  onDrop: (slot: number, name: string) => void = () => {};
  onDesync: (tick: number) => void = () => {};
  onSaved: (what: string, id: string) => void = () => {};
  onError: (msg: string) => void = () => {};
  onClose: () => void = () => {};
  /** display: a phone attached here holds these buttons */
  onPad: (slot: number, b: number, n?: number) => void = () => {};
  /** WebRTC signaling: from phone `from` (on a screen), or from this phone's screen (from = 0) */
  onSig: (from: number, d: unknown) => void = () => {};
  /** phone: what my firefly is doing */
  onFb: (d: PadView, buzz?: number, note?: string) => void = () => {};

  constructor(readonly url: string) {
    this.ws = new WebSocket(url);
    this.ws.onopen = () => { for (const q of this.queue) this.ws.send(q); this.queue = []; };
    this.ws.onmessage = (e) => this.handle(JSON.parse(String(e.data)) as S2C);
    this.ws.onclose = () => { this.closed = true; this.onClose(); };
    this.ws.onerror = () => this.onError('Could not reach the game server. Check the internet connection and try again.');
  }

  get kind(): Kind { return this.room?.me.kind ?? 'display'; }

  send(m: C2S) {
    if (this.closed) return;
    const s = JSON.stringify(m);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s); else this.queue.push(s);
  }
  /** open a room; this client is its first display */
  create(name: string, size: number, code?: string) { this.send({ t: 'create', name, size, ...(code ? { code } : {}) }); }
  /** join as a display (shows and runs the match) or a phone (a controller attached to `display`) */
  join(room: string, name: string, as: Kind = 'display', display?: number, key?: string) { this.send({ t: 'join', room, name, as, display, key }); }
  /** take a free slot (a display names the player; another name adds another player), or give back one you hold */
  claim(slot: number, name?: string) { this.send({ t: 'claim', slot, name }); }
  size(size: number) { this.send({ t: 'size', size }); }
  map(map: string) { this.send({ t: 'map', map }); }
  /** between matches: swap the two teams, or shuffle every player into a random slot */
  arrange(how: 'swap' | 'shuffle') { this.send({ t: 'arrange', how }); }
  start() { this.send({ t: 'start' }); }
  report(note: string, slot = -1) { const s = this.session; if (s) this.send({ t: 'report', tick: s.s.tick, slot, note }); }
  /** the wardrobe hat this device's players wear (every screen draws it on their fireflies) */
  hat(hat: string) { this.send({ t: 'hat', hat }); }
  /** phone: the buttons held right now */
  pad(b: number, n?: number) { this.send({ t: 'p', b, n }); }
  /** WebRTC signaling: a phone to its screen, or a screen to phone `to` */
  sig(d: unknown, to?: number) { this.send({ t: 'sig', d, to }); }
  /** display: tell the phone on `slot` about its firefly */
  fb(slot: number, d: PadView, buzz?: number, note?: string) { this.send({ t: 'fb', s: slot, d, buzz, ...(note ? { note } : {}) }); }
  close() { if (!this.closed) { this.send({ t: 'leave' }); this.ws.close(); this.closed = true; } }

  private handle(m: S2C) {
    switch (m.t) {
      case 'room': this.room = m; this.onRoom(m); break;
      case 'start': {
        const s = new RollbackSession(m.header, m.mine, { delay: m.delay, send: (x) => this.send(x) });
        s.onHash = (tick, h) => this.send({ t: 'hash', tick, h });
        if (m.past) s.preload(m.past);
        this.session = s; this.onStart(s, m.mine, !!m.past); break;
      }
      case 'in': this.session?.receive(m); break;
      case 'hand': this.session?.schedule(m.s, m.human, m.at, m.mine, m.name); this.onHand(m.s, m.human, m.mine, m.name); break;
      case 'drop': this.onDrop(m.slot, m.name); break;
      case 'desync': this.session?.mark(-1, 'desync', `relay reported a desync at tick ${m.tick}`); this.onDesync(m.tick); break;
      case 'saved': this.onSaved(m.what, m.id); break;
      case 'err': this.onError(m.msg); break;
      case 'p': this.onPad(m.s, m.b, m.n); break;
      case 'sig': this.onSig(m.from, m.d); break;
      case 'fb': this.onFb(m.d, m.buzz, m.note); break;
    }
  }
}

/** opt-in upload of a finished match log (AGENTS.md §6) */
export async function uploadLog(httpBase: string, ndjson: string): Promise<string | null> {
  try {
    const r = await fetch(`${httpBase.replace(/\/$/, '')}/logs`, { method: 'POST', headers: { 'Content-Type': 'application/x-ndjson' }, body: ndjson });
    return r.ok ? ((await r.json()) as { id: string }).id : null;
  } catch { return null; }
}
