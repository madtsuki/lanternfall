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
  | { t: 'leave' };

/** server -> client */
export type S2C =
  | { t: 'room'; code: string; host: boolean; size: number; slots: LobbySlot[]; players: string[] }
  | { t: 'start'; header: Header; mine: number[]; delay: number }
  | { t: 'in'; s: number; f: number; b: number[]; a?: number }
  | { t: 'drop'; slot: number; name: string }
  | { t: 'desync'; tick: number }
  | { t: 'saved'; what: 'report' | 'log'; id: string }
  | { t: 'err'; msg: string };

export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
