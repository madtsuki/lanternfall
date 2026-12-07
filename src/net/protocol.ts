// Wire protocol shared by the relay server and every client (AGENTS.md §2: relay over WebSocket).
// Only inputs travel during a match; everything else is derived by each display's own sim.
//
// A room holds displays and phones (docs/GDD.md §12):
//   display  shows the match and runs it (rollback). It may have players of its own (keyboard, gamepads) or none (a TV).
//   phone    a controller. It is attached to one display, which feeds its buttons into the match as a local player.
import type { Header } from './match';
import type { Team } from '../sim/sim';

export const PROTOCOL = 2;
export const DEFAULT_DELAY = 2;
export const MAX_ROLLBACK = 8;
/** how far ahead of every display a mid-match handover is scheduled, in ticks */
export const HANDOVER_MARGIN = 45;
/** a phone whose connection drops keeps its slot this long, so it can reconnect and resume (its bot does not take over) */
export const PHONE_GRACE_MS = 20_000;

export type Kind = 'display' | 'phone';

export interface LobbySlot {
  team: Team; role: 'matriarch' | 'glimmer';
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
export interface IceServer { urls: string | string[]; username?: string; credential?: string }
export interface RoomDisplay { id: number; label: string; me: boolean; host: boolean }

/** client -> server */
export type C2S =
  | { t: 'create'; name: string; size: number; code?: string }        // open a room; you are its first display. `code`: the one you hosted last, kept if it is free
  | { t: 'join'; room: string; name: string; as?: Kind; display?: number; key?: string } // phones attach to `display` (default: the host); `key`: a phone's secret, to resume after its connection drops
  | { t: 'claim'; slot: number; name?: string }  // take a free slot (a display names the player), or give back one you hold
  | { t: 'size'; size: number }
  | { t: 'map'; map: string }                                         // pick the room's map (before the match starts)
  | { t: 'arrange'; how: 'swap' | 'shuffle' }                         // between matches: swap the two teams, or shuffle every player
  | { t: 'start' }
  | { t: 'in'; s: number; f: number; b: number[]; a?: number }        // display: masks for slot s at ticks f, f+1, ...
  | { t: 'clk'; f: number }                                           // display: my frontier tick (paces the relay when no human plays)
  | { t: 'hash'; tick: number; h: string }
  | { t: 'report'; tick: number; slot: number; note: string }
  | { t: 'p'; b: number; n?: number }                                 // phone: the buttons held right now, on every change (n: sequence number)
  | { t: 'sig'; d: unknown; to?: number }                             // WebRTC signaling: a phone to its screen, or a screen to phone `to`
  | { t: 'fb'; s: number; d: PadView; buzz?: number; note?: string } // display -> the phone playing slot s (`note`: a tip or message for that player)
  | { t: 'hat'; hat: string }                                         // the wardrobe hat for this device's players (a phone's, or a screen's own)
  | { t: 'leave' };

/** server -> client */
export type S2C =
  | { t: 'room'; code: string; host: boolean; size: number; map: string; slots: LobbySlot[]; players: string[]; displays: RoomDisplay[]; me: { kind: Kind; display: number }; playing: boolean; lan?: string; ice?: IceServer[]; /** the relay's sim build (simBuild()): a screen on another build would never agree with it on who won */ sim?: string }
  | { t: 'start'; header: Header; mine: number[]; delay: number; past?: Past } // display (`past`: it joined mid-match)
  | { t: 'in'; s: number; f: number; b: number[]; a?: number }        // display
  | { t: 'hand'; s: number; human: boolean; at: number; mine: boolean; name?: string } // display: slot s changes hands at tick `at`
  | { t: 'drop'; slot: number; name: string }
  | { t: 'desync'; tick: number }
  | { t: 'saved'; what: 'report' | 'log'; id: string }
  | { t: 'p'; s: number; b: number; n?: number }                      // display: the phone on slot s holds b
  | { t: 'sig'; d: unknown; from: number }                           // WebRTC signaling from phone `from` (to a screen) or from the screen (to a phone)
  | { t: 'fb'; d: PadView; buzz?: number; note?: string }            // phone: what your firefly is doing, and a tip or message for you
  | { t: 'err'; msg: string };

/** what a screen joining mid-match needs to rebuild it: every handover and every human input so far, and how far the room has got */
export interface Past {
  hand: { tick: number; slot: number; human: boolean; note?: string }[];
  /** per slot, runs of equal input: [first tick, length, mask] */
  runs: [number, number, number][][];
  /** the room's frontier tick when this was sent */
  at: number;
}

/** what a phone controller shows about its own firefly */
export interface PadView { team: Team; form: string; alive: boolean; carrying: boolean; riding: boolean; /** your ping to the Matriarch */ call?: 'coming' | 'busy'; /** touching the beetle: holding Down would board it or tug its rider off */ beetle?: 'ride' | 'tug'; /** the match is over on the screen: the team that won */ won?: Team }

export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
