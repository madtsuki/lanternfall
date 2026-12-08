// Direct WebRTC link between a phone and the screen it plays on (docs/GDD.md §12). The relay only carries the
// signaling (offer, answer, ICE candidates); once the link opens, the phone's buttons and the screen's feedback skip it,
// so on the same Wi-Fi a press reaches the screen in a few ms instead of a round trip to a hosted relay.
// The relay path stays as the fallback: a link that never opens or drops costs nothing but the old latency.
// Nothing here touches the sim: the screen samples the buttons once per tick, as it does for relayed ones.
import type { IceServer, PadView } from './protocol';

/** what travels over the link: the phone's buttons (n: sequence number) or the screen's feedback */
export type PadMsg =
  { t: 'p'; b: number; n: number } | { t: 'fb'; d: PadView; buzz?: number; note?: string } | { t: 'hb' };
/** `g`: which link of this phone it belongs to, so a late message for a link that was replaced is ignored */
export type Sig = ({ sdp: RTCSessionDescriptionInit } | { ice: RTCIceCandidateInit | null }) & { g: number };

export const DEFAULT_ICE: IceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** a phone resends its held buttons this often over the link: a lost packet heals, and the phone's Wi-Fi stays awake */
export const PAD_RESEND_MS = 100;
/** a link that is not open by then is given up (the relay keeps carrying the buttons) */
export const LINK_TIMEOUT_MS = 10_000;
/** both ends send at least this often while the link is open (a phone's resends count), so a dead link shows within LINK_STALE_MS */
export const HEARTBEAT_MS = 250;
/** a link that has carried nothing for this long is not trusted: messages go through the relay too until it speaks again */
export const LINK_STALE_MS = 1000;
/** 'disconnected' is often a Wi-Fi blip that ICE recovers from by itself; give it this long before rebuilding the link */
export const DISCONNECT_GRACE_MS = 3000;
/** a link that won't open or keeps dropping is retried after 1 s, 2 s, 4 s... up to this */
export const RETRY_MAX_MS = 30_000;
/** a button state the link has not managed to send yet is stale: past this many queued bytes, use the relay */
const MAX_BUFFERED = 4096;

export const p2pSupported = () => typeof RTCPeerConnection !== 'undefined';

/**
 * Button states arrive over two paths (link and relay) and the link is unordered, so each phone numbers its messages and
 * the screen keeps only the newest. Keyed by the phone's relay id; a phone that reconnects gets a new id and starts over.
 */
export class PadInbox {
  private last = new Map<number, number>();
  /** true if message `n` from phone `pid` is newer than anything seen from it (messages without a number always pass) */
  accept(pid: number | undefined, n: number | undefined): boolean {
    if (pid === undefined || n === undefined) return true;
    if (n <= (this.last.get(pid) ?? 0)) return false;
    this.last.set(pid, n);
    return true;
  }
  forget(pid: number) {
    this.last.delete(pid);
  }
}

/** wait before retry `n` (0-based): 1 s, 2 s, 4 s... capped at RETRY_MAX_MS */
export const retryDelay = (n: number) => Math.min(RETRY_MAX_MS, 1000 * 2 ** Math.min(n, 15));

/** One RTCPeerConnection with two pre-negotiated channels: 'pad' (unordered, no retransmits: buttons) and 'fb' (reliable: feedback). */
export class PadLink {
  readonly pc: RTCPeerConnection;
  private pad: RTCDataChannel;
  private fb: RTCDataChannel;
  private queue: RTCIceCandidateInit[] = [];
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout>;
  private grace: ReturnType<typeof setTimeout> | undefined;
  private beat: ReturnType<typeof setInterval> | undefined;
  private lastRx = 0;
  closed = false;
  onMessage: (m: PadMsg) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  /** `offerer`: the phone starts the link; the screen answers. `signal` sends to the other side through the relay. */
  constructor(
    offerer: boolean,
    ice: IceServer[] | undefined,
    readonly gen: number,
    private signal: (d: Sig) => void,
  ) {
    this.pc = new RTCPeerConnection({ iceServers: ice ?? DEFAULT_ICE });
    this.pad = this.pc.createDataChannel('pad', {
      negotiated: true,
      id: 0,
      ordered: false,
      maxRetransmits: 0,
    });
    this.fb = this.pc.createDataChannel('fb', { negotiated: true, id: 1 });
    for (const ch of [this.pad, this.fb]) {
      ch.onmessage = (e) => {
        this.lastRx = Date.now();
        let m: PadMsg;
        try {
          m = JSON.parse(String(e.data)) as PadMsg;
        } catch {
          return;
        }
        if (m.t !== 'hb') this.onMessage(m);
      };
      ch.onclose = () => this.close();
    }
    this.pad.onopen = () => {
      clearTimeout(this.timer);
      this.lastRx = Date.now();
      this.beat = setInterval(() => this.send({ t: 'hb' }), HEARTBEAT_MS);
      this.onOpen();
    };
    this.pc.onicecandidate = (e) => this.signal({ ice: e.candidate ? e.candidate.toJSON() : null, g: gen });
    this.pc.onconnectionstatechange = () => {
      const st = this.pc.connectionState;
      if (st === 'failed' || st === 'closed') this.close();
      else if (st === 'disconnected') {
        if (!this.grace)
          this.grace = setTimeout(() => {
            if (this.pc.connectionState !== 'connected') this.close();
          }, DISCONNECT_GRACE_MS);
      } else if (st === 'connected') {
        clearTimeout(this.grace);
        this.grace = undefined;
      }
    };
    this.timer = setTimeout(() => {
      if (!this.open) this.close();
    }, LINK_TIMEOUT_MS);
    if (offerer)
      this.run(async () => {
        await this.pc.setLocalDescription();
        this.signal({ sdp: this.pc.localDescription!.toJSON(), g: gen });
      });
  }

  get open() {
    return !this.closed && this.pad.readyState === 'open';
  }
  /** open, and heard from lately: trust it alone. Open but quiet: it may be dead, so send through the relay as well. */
  get healthy() {
    return this.open && Date.now() - this.lastRx < LINK_STALE_MS;
  }

  /** a signaling message from the other side */
  receive(d: Sig) {
    if (this.closed || !d || typeof d !== 'object' || d.g !== this.gen) return;
    this.run(async () => {
      if ('sdp' in d && d.sdp) {
        await this.pc.setRemoteDescription(d.sdp);
        if (d.sdp.type === 'offer') {
          await this.pc.setLocalDescription();
          this.signal({ sdp: this.pc.localDescription!.toJSON(), g: this.gen });
        }
        for (const c of this.queue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
      } else if ('ice' in d && d.ice) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(d.ice).catch(() => {});
        else this.queue.push(d.ice);
      }
    });
  }

  /** send over the link; false when it is not open (send it through the relay instead) */
  send(m: PadMsg): boolean {
    const ch = m.t === 'p' ? this.pad : this.fb;
    if (this.closed || ch.readyState !== 'open' || (m.t !== 'fb' && ch.bufferedAmount > MAX_BUFFERED))
      return false;
    try {
      ch.send(JSON.stringify(m));
      return true;
    } catch {
      return false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.grace);
    clearInterval(this.beat);
    try {
      this.pc.close();
    } catch {
      /* already gone */
    }
    this.onClose();
  }

  /** signaling steps run one at a time, in order */
  private run(f: () => Promise<void>) {
    this.chain = this.chain.then(f).catch(() => this.close());
  }
}
