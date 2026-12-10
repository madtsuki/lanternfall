// Wire protocol shared by the relay server and every client (AGENTS.md §2: relay over WebSocket).
// Only inputs travel during a match; everything else is derived by each display's own sim.
//
// A room holds displays and phones (docs/GDD.md §12):
//   display  shows the match and runs it (rollback). It may have players of its own (keyboard, gamepads) or none (a TV).
//   phone    a controller. It is attached to one display, which feeds its buttons into the match as a local player.
import type { Header } from './match';
import type { Team } from '../sim/sim';
import type { TuneOverrides } from '../sim/world';
import type { PadView } from './protocol-schema';

export const PROTOCOL = 2;
export const DEFAULT_DELAY = 2;
/** the most input delay a display is given: past this a press feels late whatever it saves in rollbacks */
export const MAX_DELAY = 3;
const TICK_MS = 1000 / 60;

/**
 * Input delay, in ticks, for a display whose inputs take `oneWayMs` to reach the farthest other display (null: not
 * measured yet). A rollback is about `lag - delay + 1` ticks deep, so delay is spent only where it buys something:
 * 1 tick up to two ticks of lag (rollbacks stay at most 2 deep, and a press lands 17 ms sooner than the old fixed 2),
 * 2 up to four, 3 beyond. Displays in one match may differ: an input names its tick, so logs stay identical
 * (tests/net.test.ts).
 */
export function inputDelayFor(oneWayMs: number | null): number {
  if (oneWayMs === null || !Number.isFinite(oneWayMs) || oneWayMs < 0) return DEFAULT_DELAY;
  const lag = oneWayMs / TICK_MS;
  return lag <= 2 ? 1 : lag <= 4 ? 2 : MAX_DELAY;
}
export const MAX_ROLLBACK = 8;
/** how far ahead of every display a mid-match handover is scheduled, in ticks */
export const HANDOVER_MARGIN = 45;
/** a phone whose connection drops keeps its slot this long, so it can reconnect and resume (its bot does not take over) */
export const PHONE_GRACE_MS = 20_000;
/** a screen whose connection drops keeps its seat (its own players' slots, its phones' slots and the phones attached to
 *  it) this long, so it can reconnect with its key and play on. Without it, a single screen's Wi-Fi blip closed the room
 *  and kicked every phone out. */
export const SCREEN_GRACE_MS = 20_000;
/** In a room with other screens, a screen that dropped mid-match and is still gone after this long has its slots
 *  played by their bots until it is back: the other screens wait for its inputs, so every one of them is frozen while
 *  it is away. A blip shorter than this costs no handover; a longer one costs the others this much and no more. */
export const SCREEN_COVER_MS = 2_000;

export type Kind = 'display' | 'phone';

export interface LobbySlot {
  team: Team;
  role: 'matriarch' | 'glimmer';
  /** who plays it; absent = bot */
  owner?: string;
  /** id of the display that runs this player's input */
  display?: number;
  /** played from a phone */
  phone?: boolean;
  /** this client claimed it (a display's own player, or this phone) */
  mine?: boolean;
  /** the phone playing it (its relay id), so its screen can match a direct WebRTC link to the slot */
  pid?: number;
  /** the wardrobe hat its player wears (src/client/cosmetics.ts), chosen on the device that claimed it: cosmetic only,
   *  never in the sim or a match log */
  hat?: string;
}
/** a STUN or TURN server for WebRTC, as RTCIceServer */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}
export interface RoomDisplay {
  id: number;
  label: string;
  me: boolean;
  host: boolean;
}

/** client -> server: defined, with every field's rules, by the schemas in protocol-schema.ts (the relay checks each frame against them) */
export type { C2S, PadView } from './protocol-schema';

/** server -> client */
export type S2C =
  | {
      t: 'room';
      code: string;
      host: boolean;
      size: number;
      map: string;
      /** the room's Advanced rules: tuning overrides by key (absent: the shipped rules) */
      tune?: TuneOverrides;
      slots: LobbySlot[];
      players: string[];
      displays: RoomDisplay[];
      me: { kind: Kind; display: number };
      playing: boolean;
      lan?: string;
      ice?: IceServer[];
      /** the relay's sim build (simBuild()): a screen on another build would never agree with it on who won */ sim?: string;
    }
  | { t: 'start'; header: Header; mine: number[]; delay: number; past?: Past } // display (`past`: it joined mid-match)
  | { t: 'in'; s: number; f: number; b: number[]; a?: number } // display
  | { t: 'hand'; s: number; human: boolean; at: number; mine: boolean; name?: string } // display: slot s changes hands at tick `at`
  | { t: 'drop'; slot: number; name: string }
  | { t: 'desync'; tick: number }
  | { t: 'saved'; what: 'report' | 'log'; id: string }
  | { t: 'report'; tick: number; slot: number; kind: 'report' | 'crash'; note: string } // display: the one marker of a report, as the relay logged it (every screen logs the same line)
  | { t: 'p'; s: number; b: number; n?: number } // display: the phone on slot s holds b
  | { t: 'sig'; d: unknown; from: number } // WebRTC signaling from phone `from` (to a screen) or from the screen (to a phone)
  | { t: 'fb'; d: PadView; buzz?: number; note?: string } // phone: what your firefly is doing, and a tip or message for you
  | { t: 'err'; msg: string; code?: ErrCode }; // `code` names the refusal so a client can say it in its own language; `msg` is the English

/** why the relay turned a client down (each has a string: `err.<code>` in data/strings) */
export type ErrCode =
  | 'room_closed'
  | 'server_full'
  // the relay is stopping for a restart: it takes no new room and starts no new match
  | 'busy'
  | 'too_many_tries'
  | 'no_room'
  | 'room_full'
  // this address already has as many rooms open as one address may
  | 'too_many_rooms'
  // the relay asks for a check that a person is hosting, and got no good answer
  | 'challenge';

/** what a screen joining mid-match needs to rebuild it: every handover and every human input so far, and how far the room has got */
export interface Past {
  hand: { tick: number; slot: number; human: boolean; note?: string }[];
  /** per slot, runs of equal input: [first tick, length, mask] */
  runs: [number, number, number][][];
  /** the room's frontier tick when this was sent */
  at: number;
}

export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
