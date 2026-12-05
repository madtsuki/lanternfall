// Client side of the relay: lobby state plus a RollbackSession once the match starts.
// Uses the standard WebSocket, so it runs in browsers and in Node 22+ (tests, agents).
import { RollbackSession } from './rollback';
import type { C2S, S2C, PadView } from './protocol';

type RoomMsg = Extract<S2C, { t: 'room' }>;

export class NetClient {
  private ws: WebSocket;
  private queue: string[] = [];
  room: RoomMsg | null = null;
  session: RollbackSession | null = null;
  mine: number[] = [];
  closed = false;
  onRoom: (r: RoomMsg) => void = () => {};
  onStart: (s: RollbackSession, mine: number[]) => void = () => {};
  onDrop: (slot: number, name: string) => void = () => {};
  onDesync: (tick: number) => void = () => {};
  onSaved: (what: string, id: string) => void = () => {};
  onError: (msg: string) => void = () => {};
  onClose: () => void = () => {};
  // party mode
  onGo: () => void = () => {};
  onPad: (slot: number, b: number) => void = () => {};
  onFb: (d: PadView, buzz?: number) => void = () => {};

  constructor(readonly url: string) {
    this.ws = new WebSocket(url);
    this.ws.onopen = () => { for (const q of this.queue) this.ws.send(q); this.queue = []; };
    this.ws.onmessage = (e) => this.handle(JSON.parse(String(e.data)) as S2C);
    this.ws.onclose = () => { this.closed = true; this.onClose(); };
    this.ws.onerror = () => this.onError('Could not reach the relay server.');
  }

  send(m: C2S) {
    if (this.closed) return;
    const s = JSON.stringify(m);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s); else this.queue.push(s);
  }
  create(name: string, size: number) { this.send({ t: 'create', name, size }); }
  join(room: string, name: string) { this.send({ t: 'join', room, name }); }
  claim(slot: number) { this.send({ t: 'claim', slot }); }
  size(size: number) { this.send({ t: 'size', size }); }
  start() { this.send({ t: 'start' }); }
  report(note: string) { const s = this.session; if (s) this.send({ t: 'report', tick: s.s.tick, slot: this.mine[0] ?? -1, note }); }
  /** party: open a room as its screen */
  screen(size: number) { this.send({ t: 'screen', size }); }
  /** party phone: the buttons held right now */
  pad(b: number) { this.send({ t: 'p', b }); }
  /** party screen: tell the phone on `slot` about its firefly */
  fb(slot: number, d: PadView, buzz?: number) { this.send({ t: 'fb', s: slot, d, buzz }); }
  /** party screen: the match is over */
  over() { this.send({ t: 'over' }); }
  close() { if (!this.closed) { this.send({ t: 'leave' }); this.ws.close(); this.closed = true; } }

  private handle(m: S2C) {
    switch (m.t) {
      case 'room': this.room = m; this.onRoom(m); break;
      case 'start': {
        this.mine = m.mine;
        const s = new RollbackSession(m.header, m.mine, { delay: m.delay, send: (x) => this.send(x) });
        s.onHash = (tick, h) => this.send({ t: 'hash', tick, h });
        this.session = s; this.onStart(s, m.mine); break;
      }
      case 'in': this.session?.receive(m); break;
      case 'drop': this.onDrop(m.slot, m.name); break;
      case 'desync': this.session?.mark(-1, 'desync', `relay reported a desync at tick ${m.tick}`); this.onDesync(m.tick); break;
      case 'saved': this.onSaved(m.what, m.id); break;
      case 'err': this.onError(m.msg); break;
      case 'go': this.onGo(); break;
      case 'p': this.onPad(m.s, m.b); break;
      case 'fb': this.onFb(m.d, m.buzz); break;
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
