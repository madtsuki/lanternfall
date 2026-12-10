// The client -> server half of the wire protocol, as zod schemas: the relay checks every frame against them, and the
// TypeScript types the clients use (protocol.ts: C2S, PadView) are inferred from them, so the two cannot drift.
// Clients import this file with `import type` only: zod must not land in the web bundle.
import * as z from 'zod';
import { ALL_BITS } from '../sim/bits';

const tick = z.number().int();
const slotIndex = z.number().int();
/** an input mask: only the bits the sim knows */
const inputMask = z.number().transform((value) => (value | 0) & ALL_BITS);
const team = z.union([z.literal(0), z.literal(1)]);

const CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

/** a name as every screen shows it: letters, digits and a little punctuation, 16 characters, never empty */
function cleanPlayerName(name: string): string {
  const cleaned = name
    .replace(/[^\p{L}\p{N} _.'-]/gu, '')
    .trim()
    .slice(0, 16);
  return cleaned || 'Player';
}
const playerName = z.string().transform(cleanPlayerName);

/** a device's pseudonymous player id (random, client-made, never a name): short and plain, or it is dropped */
const playerId = z
  .string()
  .optional()
  .transform((id) => (id !== undefined && /^[A-Za-z0-9_-]{1,32}$/.test(id) ? id : undefined));

/** a phone's secret for resuming after its connection drops: long enough to be one, or it is dropped */
const resumeKey = z
  .string()
  .optional()
  .transform((key) => (key !== undefined && key.length >= 16 && key.length <= 64 ? key : undefined));

/** a wardrobe hat id; anything else means no hat */
const hatId = z
  .string()
  .optional()
  .transform((hat) => (hat !== undefined && /^[a-z]{1,16}$/.test(hat) ? hat : undefined));

/** a player's own words in a report: one line, 500 characters */
const reportNote = z.string().transform((note) => note.replace(CONTROL_CHARACTERS, ' ').slice(0, 500));

/** what a phone controller shows about its own firefly */
export const padViewSchema = z.object({
  team,
  form: z.string(),
  alive: z.boolean(),
  carrying: z.boolean(),
  riding: z.boolean(),
  /** your ping to the Matriarch */
  call: z.enum(['coming', 'busy']).optional(),
  /** touching the beetle: holding Down would board it or tug its rider off */
  beetle: z.enum(['ride', 'tug']).optional(),
  /** the match is over on the screen: the team that won */
  won: team.optional(),
});

/** client -> server */
export const c2sSchema = z.discriminatedUnion('t', [
  // open a room; you are its first display. `code`: the one you hosted last, kept if it is free; `key`: this screen's
  // secret, to resume its seat after its connection drops
  z.object({
    t: z.literal('create'),
    name: playerName,
    size: z.number(),
    code: z.string().optional(),
    pid: playerId,
    key: resumeKey,
    // the token of the check that a person is hosting, when the relay has one set (the kit holds the same bound)
    challenge: z.string().min(1).max(8192).optional(),
  }),
  // `pid`: this device's pseudonymous player id: the relay puts it on its players' slots in the match header.
  // Phones attach to `display` (default: the host); `key`: a phone's or a screen's secret, to resume after its
  // connection drops
  z.object({
    t: z.literal('join'),
    room: z.string(),
    name: playerName,
    as: z.enum(['display', 'phone']).optional(),
    display: z.number().optional(),
    key: resumeKey,
    pid: playerId,
  }),
  // take a free slot (a display names the player), or give back one you hold
  z.object({ t: z.literal('claim'), slot: slotIndex, name: playerName.optional() }),
  z.object({ t: z.literal('size'), size: z.number() }),
  // pick the room's map (before the match starts)
  z.object({ t: z.literal('map'), map: z.string() }),
  // the room's Advanced rules (before the match starts): tuning overrides by key; the relay keeps only known knobs,
  // each inside its range (cleanOverrides)
  z.object({ t: z.literal('tune'), tune: z.record(z.string().max(48), z.number()) }),
  // between matches: swap the two teams, or shuffle every player
  z.object({ t: z.literal('arrange'), how: z.enum(['swap', 'shuffle']) }),
  z.object({ t: z.literal('start') }),
  // display: masks for slot s at ticks f, f+1, ...
  z.object({
    t: z.literal('in'),
    s: slotIndex,
    f: tick,
    b: z.array(inputMask).max(64),
    a: z.number().optional(),
  }),
  // display: my frontier tick (paces the relay when no human plays)
  z.object({ t: z.literal('clk'), f: tick }),
  z.object({ t: z.literal('hash'), tick, h: z.string().max(32) }),
  // `tick`: omitted (a phone has none), the relay stamps its own; a phone's slot is always its own
  z.object({
    t: z.literal('report'),
    tick: tick.optional(),
    slot: slotIndex,
    note: reportNote,
    kind: z.enum(['report', 'crash']).optional(),
  }),
  // phone: the buttons held right now, on every change (n: sequence number)
  z.object({ t: z.literal('p'), b: inputMask, n: z.number().optional() }),
  // WebRTC signaling: a phone to its screen, or a screen to phone `to`
  z.object({ t: z.literal('sig'), d: z.unknown(), to: z.number().optional() }),
  // display -> the phone playing slot s (`note`: a tip or message for that player)
  z.object({
    t: z.literal('fb'),
    s: slotIndex,
    d: padViewSchema,
    buzz: z.number().optional(),
    note: z
      .string()
      .transform((note) => note.slice(0, 280))
      .optional(),
  }),
  // the wardrobe hat for this device's players (a phone's, or a screen's own)
  z.object({ t: z.literal('hat'), hat: hatId }),
  z.object({ t: z.literal('leave') }),
]);

/** a message as a client writes it */
export type C2S = z.input<typeof c2sSchema>;
/** a message as the relay handles it: checked, with names, ids and notes cleaned */
export type C2SMessage = z.output<typeof c2sSchema>;
export type PadView = z.infer<typeof padViewSchema>;
