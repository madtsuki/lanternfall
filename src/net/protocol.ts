// Wire protocol shared by the relay server and every client (AGENTS.md §2: relay over WebSocket).
// Only inputs travel during a match; everything else is derived by each peer's own sim.
import type { Header } from './match';
import type { Team } from '../sim/sim';

export const PROTOCOL = 1;
export const DEFAULT_DELAY = 2;
export const MAX_ROLLBACK = 8;

export interface LobbySlot { team: Team; role: 'matriarch' | 'glimmer'; owner?: string; mine?: boolean }

/** client -> server */
export type C2S =
  | { t: 'create'; name: string; size: number }
  | { t: 'join'; room: string; name: string }
  | { t: 'claim'; slot: number }            // claim a free slot, or release one you hold
  | { t: 'size'; size: number }             // host only
  | { t: 'start' }                          // host only
  | { t: 'in'; s: number; f: number; b: number[]; a?: number } // masks for slot s at ticks f, f+1, ...
  | { t: 'hash'; tick: number; h: string }
  | { t: 'report'; tick: number; slot: number; note: string }
  | { t: 'leave' }
  // party mode: one screen runs the match, phones are controllers (docs/GDD.md §12)
  | { t: 'screen'; size: number }           // create a party room as its screen
  | { t: 'p'; b: number }                   // a phone's held buttons, sent on every change
  | { t: 'fb'; s: number; d: PadView; buzz?: number } // screen -> the phone on slot s
  | { t: 'over' };                          // screen: match finished, back to the lobby

/** server -> client */
export type S2C =
  | { t: 'room'; code: string; host: boolean; size: number; slots: LobbySlot[]; players: string[]; party?: boolean; playing?: boolean; lan?: string }
  | { t: 'go' }                                         // party screen: start the match
  | { t: 'p'; s: number; b: number }                    // party screen: phone on slot s holds b
  | { t: 'fb'; d: PadView; buzz?: number }              // party phone: what your firefly is doing
  | { t: 'start'; header: Header; mine: number[]; delay: number }
  | { t: 'in'; s: number; f: number; b: number[]; a?: number }
  | { t: 'drop'; slot: number; name: string }
  | { t: 'desync'; tick: number }
  | { t: 'saved'; what: 'report' | 'log'; id: string }
  | { t: 'err'; msg: string };

/** what a phone controller shows about its own firefly */
export interface PadView { team: Team; form: string; alive: boolean; carrying: boolean; riding: boolean }

export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
