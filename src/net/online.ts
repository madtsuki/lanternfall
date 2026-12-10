// Client side of the relay: room state, plus a RollbackSession once a match starts on this display.
// Uses the standard WebSocket, so it runs in browsers and in Node 22+ (tests, agents).
// The same class serves displays (which run the match) and phones (which only send buttons).
import { RollbackSession } from './rollback';
import type { C2S, S2C, PadView, Kind, ErrCode } from './protocol';
import type { TuneOverrides } from '../sim/world';

export type RoomMsg = Extract<S2C, { t: 'room' }>;

// Why no reconnecting-socket library (AGENTS.md §13; partysocket's ReconnectingWebSocket was the candidate): to the
// relay a new socket is a new client. Getting back in is a protocol step (a phone or a screen resumes with its key; a
// screen gets a new session and replays the match to catch up), nothing queued for the old socket may be replayed on the new one,
// and both give up on a deadline, not a retry count. So one NetClient is one connection; the callers (src/pad/main.ts
// reconnect, src/client/main.ts lostRoom) make a new one. What a library would replace is two backoff lines.
export class NetClient {
  private ws: WebSocket;
  private queue: string[] = [];
  room: RoomMsg | null = null;
  session: RollbackSession | null = null;
  closed = false;
  /** the socket opened at least once (a close before that means the relay could not be reached) */
  opened = false;
  onRoom: (r: RoomMsg) => void = () => {};
  /** a match starts on this display; `late`: it was already running, and the session must catch up (RollbackSession.behind) */
  onStart: (s: RollbackSession, mine: number[], late: boolean) => void = () => {};
  /** display: a slot changes hands mid-match (already scheduled on the session) */
  onHand: (slot: number, human: boolean, mine: boolean, name?: string) => void = () => {};
  onDrop: (slot: number, name: string) => void = () => {};
  onDesync: (tick: number) => void = () => {};
  onSaved: (what: string, id: string) => void = () => {};
  /** display: someone in the room reported a problem (already in this screen's log, as the relay logged it) */
  onReport: (tick: number, slot: number, kind: string) => void = () => {};
  /** the relay said no (`err`): a room that does not exist, a full room... Never a transport failure: that is onClose. */
  onError: (msg: string, code?: ErrCode) => void = () => {};
  /** the socket closed or never opened (`opened`: it had connected first). Callers decide whether to retry. */
  onClose: (opened: boolean) => void = () => {};
  /** display: a phone attached here holds these buttons */
  onPad: (slot: number, b: number, n?: number) => void = () => {};
  /** WebRTC signaling: from phone `from` (on a screen), or from this phone's screen (from = 0) */
  onSig: (from: number, d: unknown) => void = () => {};
  /** phone: what my firefly is doing */
  onFb: (d: PadView, buzz?: number, note?: string) => void = () => {};

  constructor(readonly url: string) {
    this.ws = new WebSocket(url);
    this.ws.onopen = () => {
      this.opened = true;
      for (const q of this.queue) this.ws.send(q);
      this.queue = [];
    };
    this.ws.onmessage = (e) => {
      let m: S2C;
      try {
        m = JSON.parse(String(e.data)) as S2C;
      } catch {
        return;
      } // not ours: ignore it
      if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
      this.handle(m);
    };
    // a transport failure is always followed by a close: report it once, there, so a Wi-Fi blip is never mistaken
    // for the relay refusing us
    this.ws.onclose = () => {
      this.closed = true;
      this.onClose(this.opened);
    };
    this.ws.onerror = () => {};
  }

  get kind(): Kind {
    return this.room?.me.kind ?? 'display';
  }

  send(m: C2S) {
    if (this.closed) return;
    const s = JSON.stringify(m);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
    else this.queue.push(s);
  }
  /** open a room; this client is its first display. `key`: its secret for resuming its seat after a drop */
  create(name: string, size: number, code?: string, pid?: string, key?: string, challenge?: string) {
    this.send({
      t: 'create',
      name,
      size,
      ...(code ? { code } : {}),
      ...(pid ? { pid } : {}),
      ...(key ? { key } : {}),
      ...(challenge ? { challenge } : {}),
    });
  }
  /** join as a display (shows and runs the match) or a phone (a controller attached to `display`) */
  join(room: string, name: string, as: Kind = 'display', display?: number, key?: string, pid?: string) {
    this.send({ t: 'join', room, name, as, display, key, ...(pid ? { pid } : {}) });
  }
  /** take a free slot (a display names the player; another name adds another player), or give back one you hold */
  claim(slot: number, name?: string) {
    this.send({ t: 'claim', slot, name });
  }
  size(size: number) {
    this.send({ t: 'size', size });
  }
  map(map: string) {
    this.send({ t: 'map', map });
  }
  /** the room's Advanced rules for its next match: tuning overrides by key */
  tune(tune: TuneOverrides) {
    this.send({ t: 'tune', tune });
  }
  /** between matches: swap the two teams, or shuffle every player into a random slot */
  arrange(how: 'swap' | 'shuffle') {
    this.send({ t: 'arrange', how });
  }
  start() {
    this.send({ t: 'start' });
  }
  /** report a problem (or a crash). The relay logs the one marker and sends it to every screen, this one included, so
   *  nobody marks it locally. A phone has no tick or slot to give: the relay stamps its own tick and the phone's slot. */
  report(note: string, slot = -1, kind: 'report' | 'crash' = 'report') {
    const s = this.session;
    this.send({
      t: 'report',
      ...(s ? { tick: s.s.tick } : {}),
      slot,
      note: note.slice(0, 500),
      ...(kind === 'crash' ? { kind } : {}),
    });
  }
  /** the wardrobe hat this device's players wear (every screen draws it on their fireflies) */
  hat(hat: string) {
    this.send({ t: 'hat', hat });
  }
  /** phone: the buttons held right now */
  pad(b: number, n?: number) {
    this.send({ t: 'p', b, n });
  }
  /** WebRTC signaling: a phone to its screen, or a screen to phone `to` */
  sig(d: unknown, to?: number) {
    this.send({ t: 'sig', d, to });
  }
  /** display: tell the phone on `slot` about its firefly */
  fb(slot: number, d: PadView, buzz?: number, note?: string) {
    this.send({ t: 'fb', s: slot, d, buzz, ...(note ? { note } : {}) });
  }
  close() {
    if (!this.closed) {
      this.send({ t: 'leave' });
      this.ws.close();
      this.closed = true;
    }
  }

  private handle(m: S2C) {
    switch (m.t) {
      case 'room':
        this.room = m;
        this.onRoom(m);
        break;
      case 'start': {
        const s = new RollbackSession(m.header, m.mine, { delay: m.delay, send: (x) => this.send(x) });
        s.onHash = (tick, h) => this.send({ t: 'hash', tick, h });
        // handover notes carry the name a player typed: never into this screen's log (AGENTS.md §6: no PII)
        if (m.past)
          s.preload({
            ...m.past,
            hand: m.past.hand.map((h) => ({ tick: h.tick, slot: h.slot, human: h.human })),
          });
        this.session = s;
        this.onStart(s, m.mine, !!m.past);
        break;
      }
      case 'in':
        this.session?.receive(m);
        break;
      case 'hand':
        this.session?.schedule(m.s, m.human, m.at, m.mine);
        this.onHand(m.s, m.human, m.mine, m.name);
        break;
      case 'drop':
        this.onDrop(m.slot, m.name);
        break;
      case 'desync':
        this.session?.mark(-1, 'desync', `relay reported a desync at tick ${m.tick}`);
        this.onDesync(m.tick);
        break;
      case 'saved':
        this.onSaved(m.what, m.id);
        break;
      case 'report':
        if (this.session && Number.isInteger(m.tick) && Number.isInteger(m.slot)) {
          const kind = m.kind === 'crash' ? 'crash' : 'report';
          this.session.mark(m.slot, kind, String(m.note ?? ''), m.tick);
          this.onReport(m.tick, m.slot, kind);
        }
        break;
      case 'err':
        this.onError(m.msg, m.code);
        break;
      case 'p':
        this.onPad(m.s, m.b, m.n);
        break;
      case 'sig':
        this.onSig(m.from, m.d);
        break;
      case 'fb':
        this.onFb(m.d, m.buzz, m.note);
        break;
    }
  }
}

/** opt-in upload of a finished match log (AGENTS.md §6) */
export async function uploadLog(httpBase: string, ndjson: string): Promise<string | null> {
  try {
    const r = await fetch(`${httpBase.replace(/\/$/, '')}/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: ndjson,
    });
    return r.ok ? ((await r.json()) as { id: string }).id : null;
  } catch {
    return null;
  }
}
