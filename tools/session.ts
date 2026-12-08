// A headless match an agent steps, observes and acts in (AGENTS.md §5). The CLI (tools/cli.ts) and the MCP
// server (tools/mcp.ts) both use this module, so they cannot drift apart.
//
// A Session serialises to an ordinary match log plus one `marker` line (kind "session": the tick reached and
// the masks human slots are holding). It rebuilds by running the match again: bots are deterministic, so
// only the human inputs need to come from the log.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import botsJson from '../data/bots.json';
import { Match, lineup, type SlotSpec } from '../src/net/match';
import { parseLog } from '../src/net/replay';
import { observeAscii } from '../src/sim/observe';
import {
  type State,
  type Ev,
  type Team,
  TEAM,
  B,
  hashState,
  cloneState,
  visibleTo,
  isDark,
  progress,
} from '../src/sim/sim';
import { ALL_BITS } from '../src/sim/bits';
import { type World, MAPS, DEFAULT_MAP } from '../src/sim/world';
import { type Tier, pickBots } from '../src/ai/bot';
import { readLog } from './replay-tools';

export const TIERS: Tier[] = ['bronze', 'silver', 'gold'];

interface BotEntry {
  id: string;
  roles: string[];
}
const botEntries: BotEntry[] = botsJson.personalities;
/** personality id -> the roles it may play (data/bots.json) */
export const BOT_ROLES: Record<string, string[]> = Object.fromEntries(
  botEntries.map((bot) => [bot.id, bot.roles]),
);
/** every personality that plays today (Mirror is the imitation bot of a later milestone) */
export const ROSTER = Object.keys(BOT_ROLES).filter((id) => id !== 'mirror');

const BUTTONS: Record<string, number> = B;

// ------------------------------------------------------------------ small parsers

/** An input mask from a number ("18") or button names ("R+JUMP"); see src/sim/bits.ts. */
export function parseMask(value: string | number): number {
  if (typeof value === 'number') {
    return value & ALL_BITS;
  }
  if (/^\d+$/.test(value.trim())) {
    return Number(value) & ALL_BITS;
  }
  let mask = 0;
  for (const name of value.split(/[+|,\s]+/).filter(Boolean)) {
    const bit = BUTTONS[name.toUpperCase()];
    if (bit === undefined) {
      throw new Error(`unknown button ${name}; one of ${Object.keys(B).join(', ')}`);
    }
    mask |= bit;
  }
  return mask;
}

function isTier(value: string): value is Tier {
  return TIERS.some((tier) => tier === value);
}

/** "gold,bronze" -> the bot skill tier of each team ("gold" alone means both). */
export function parseTiers(value: string | undefined): [Tier, Tier] {
  const names = (value ?? 'silver,silver').split(',');
  const tiers = names.map((name) => {
    if (!isTier(name)) {
      throw new Error(`unknown tier ${name}; one of ${TIERS.join(', ')}`);
    }
    return name;
  });
  return [tiers[0], tiers[1] ?? tiers[0]];
}

/** "all", or map ids joined by commas; nothing means the default map. */
export function parseMaps(value: string | undefined): string[] {
  let maps = [DEFAULT_MAP];
  if (value === 'all') {
    maps = Object.keys(MAPS);
  } else if (value) {
    maps = value.split(',');
  }
  for (const map of maps) {
    if (!MAPS[map]) {
      throw new Error(`unknown map ${map}; one of ${Object.keys(MAPS).join(', ')}`);
    }
  }
  return maps;
}

interface SlotRequest {
  kind: 'human' | 'bot';
  bot?: string;
  tier?: Tier;
}

// The slot spec ("dusk:bot/forager@gold") is this game's own notation, fixed by AGENTS.md §5: there is no
// library for it, so it is parsed here.
const SLOT_PATTERN = /^(dusk|dawn):(human|bot)(?:\/([a-z_]+))?(?:@([a-z]+))?$/;

function parseSlotRequest(part: string): { team: Team; request: SlotRequest } {
  const found = SLOT_PATTERN.exec(part);
  if (!found) {
    throw new Error(`bad slot "${part}"; expected dusk|dawn:human or dusk|dawn:bot[/personality][@tier]`);
  }
  const [, teamName, kind, bot, tier] = found;
  if (bot && !BOT_ROLES[bot]) {
    throw new Error(`unknown bot ${bot}; one of ${Object.keys(BOT_ROLES).join(', ')}`);
  }
  if (tier && !isTier(tier)) {
    throw new Error(`unknown tier ${tier}; one of ${TIERS.join(', ')}`);
  }
  return {
    team: teamName === 'dusk' ? 0 : 1,
    request: { kind: kind === 'human' ? 'human' : 'bot', bot, tier: tier && isTier(tier) ? tier : undefined },
  };
}

/**
 * "dusk:bot/forager,dusk:human,dawn:bot,dawn:bot/harrier@gold": one entry per player. The first entry of
 * each team is its Matriarch, the rest are Glimmers. A bot with no personality gets the seed's usual pick.
 */
export function parseSlots(
  spec: string,
  seed: number,
  tiers: [Tier, Tier] = ['silver', 'silver'],
): SlotSpec[] {
  const requests: [SlotRequest[], SlotRequest[]] = [[], []];
  const parts = spec
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const { team, request } = parseSlotRequest(part);
    requests[team].push(request);
  }

  const slots: SlotSpec[] = [];
  const teams: Team[] = [0, 1];
  for (const team of teams) {
    const teamRequests = requests[team];
    if (teamRequests.length === 0) {
      throw new Error(`${TEAM[team]} has no players: each team needs at least its Matriarch`);
    }
    const picks = pickBots(seed, team, teamRequests.length - 1);
    teamRequests.forEach((request, index) => {
      const role = index === 0 ? 'matriarch' : 'glimmer';
      if (request.kind === 'human') {
        slots.push({ team, role, kind: 'human' });
        return;
      }
      const usualPick = index === 0 ? picks.matriarch : (picks.glimmers[index - 1] ?? 'opportunist');
      slots.push({
        team,
        role,
        kind: 'bot',
        bot: request.bot ?? usualPick,
        tier: request.tier ?? tiers[team],
      });
    });
  }
  return slots;
}

/** One input change, as a match log writes it. */
export const inputLineSchema = z.object({
  tick: z.number().int().nonnegative(),
  slot: z.number().int().nonnegative(),
  b: z.number().int().nonnegative(),
});
export type InputLine = z.infer<typeof inputLineSchema>;

/** {tick, slot, b} lines from a JSON array or NDJSON. A match log works: its other lines are skipped. */
export function parseInputs(text: string): InputLine[] {
  const trimmed = text.trim();
  const rows: unknown[] = trimmed.startsWith('[')
    ? z.array(z.unknown()).parse(JSON.parse(trimmed))
    : trimmed
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
  const inputs: InputLine[] = [];
  for (const row of rows) {
    const lineType = z.object({ t: z.string().optional() }).safeParse(row);
    if (!lineType.success || (lineType.data.t !== undefined && lineType.data.t !== 'input')) {
      continue;
    }
    inputs.push(inputLineSchema.parse(row));
  }
  return inputs;
}

// ------------------------------------------------------------------ a live headless match

export interface NewMatch {
  map?: string;
  seed?: number;
  /** players per team when `slots` is not given: all bots */
  size?: number;
  slots?: string;
  tiers?: [Tier, Tier];
}

const SESSION_MARKER = 'session';
const sessionNoteSchema = z.object({ held: z.array(z.number().int()), hash: z.string() });
const sessionMarkerSchema = z.object({
  t: z.literal('marker'),
  kind: z.literal(SESSION_MARKER),
  tick: z.number().int().nonnegative(),
  note: z.string(),
});

interface SavedPoint {
  tick: number;
  held: number[];
  hash: string;
}

/** Split a session file into the match log and the point the session had reached. */
function splitSessionText(text: string): { logText: string; saved: SavedPoint } {
  const logLines: string[] = [];
  let saved: SavedPoint | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    const marker = sessionMarkerSchema.safeParse(JSON.parse(line));
    if (marker.success) {
      const note = sessionNoteSchema.parse(JSON.parse(marker.data.note));
      saved = { tick: marker.data.tick, held: note.held, hash: note.hash };
    } else {
      logLines.push(line);
    }
  }
  if (!saved) {
    throw new Error('not a session file (no session marker); start one with `match new`');
  }
  return { logText: logLines.join('\n'), saved };
}

export class Session {
  /** the mask each slot's human is holding (bot slots ignore theirs) */
  readonly held: number[];

  private constructor(readonly match: Match) {
    this.held = match.header.slots.map(() => 0);
  }

  static create(options: NewMatch = {}): Session {
    const seed = options.seed ?? 1;
    const tiers = options.tiers ?? ['silver', 'silver'];
    const map = options.map ?? DEFAULT_MAP;
    if (!MAPS[map]) {
      throw new Error(`unknown map ${map}; one of ${Object.keys(MAPS).join(', ')}`);
    }
    const slots = options.slots
      ? parseSlots(options.slots, seed, tiers)
      : lineup(seed, options.size ?? 5, [], tiers);
    return new Session(Match.create(seed, slots, 'node', map));
  }

  /** Rebuild from text() by running the match again with the logged human inputs. */
  static parse(text: string): Session {
    const { logText, saved } = splitSessionText(text);
    const log = parseLog(logText);
    const session = new Session(new Match(log.header));
    const match = session.match;
    const masks = log.header.slots.map(() => 0);
    while (match.s.tick < saved.tick && match.s.winner < 0) {
      for (const input of log.inputs.get(match.s.tick + 1) ?? []) {
        masks[input.slot] = input.b;
      }
      match.tick((slot) => masks[slot]);
    }
    const hash = hashState(match.s);
    if (match.s.tick !== saved.tick || hash !== saved.hash) {
      throw new Error(
        `session does not rebuild: tick ${match.s.tick} hash ${hash}, saved tick ${saved.tick} hash ` +
          `${saved.hash} (the sim, the bots or the tuning changed since it was saved; start a new one)`,
      );
    }
    saved.held.forEach((mask, slot) => {
      session.held[slot] = mask;
    });
    return session;
  }

  static load(file: string): Session {
    if (!fs.existsSync(file)) {
      throw new Error(`no session at ${file}; start one with \`match new\``);
    }
    return Session.parse(readLog(file));
  }

  get state(): State {
    return this.match.s;
  }

  get world(): World {
    return this.match.w;
  }

  /** The match log so far (a valid log: `replay load` verifies it). */
  log(): string {
    return this.match.ndjson();
  }

  /** The log plus the session marker: what save() writes and parse() reads. */
  text(): string {
    const note = JSON.stringify({ held: this.held, hash: hashState(this.state) });
    const marker = { t: 'marker', tick: this.state.tick, slot: -1, kind: SESSION_MARKER, note };
    return `${this.log()}${JSON.stringify(marker)}\n`;
  }

  save(file: string): void {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, this.text());
  }

  isHuman(slot: number): boolean {
    return slot >= 0 && slot < this.match.bots.length && this.match.bots[slot] === null;
  }

  /** Hold `mask` on a human slot from the next tick on. */
  act(slot: number, mask: number): void {
    if (!this.isHuman(slot)) {
      const humanSlots = this.match.bots.flatMap((bot, index) => (bot ? [] : [index]));
      throw new Error(`slot ${slot} is not a human slot (human slots: ${humanSlots.join(', ') || 'none'})`);
    }
    this.held[slot] = mask & ALL_BITS;
  }

  /**
   * Advance `ticks`. `inputs` are log-style {tick, slot, b} lines (absolute ticks) for human slots, applied
   * as their tick comes. Returns the status and the events a player would notice.
   */
  step(ticks: number, inputs: InputLine[] = []) {
    const inputsByTick = new Map<number, InputLine[]>();
    for (const input of inputs) {
      const sameTick = inputsByTick.get(input.tick) ?? [];
      sameTick.push(input);
      inputsByTick.set(input.tick, sameTick);
    }
    const events: Ev[] = [];
    for (let stepped = 0; stepped < ticks && this.state.winner < 0; stepped++) {
      for (const input of inputsByTick.get(this.state.tick + 1) ?? []) {
        if (this.isHuman(input.slot)) {
          this.held[input.slot] = input.b & ALL_BITS;
        }
      }
      const tickEvents = this.match.tick((slot) => this.held[slot]);
      events.push(...tickEvents.filter((event) => !event.noisy));
    }
    return { ...this.status(), events };
  }

  status() {
    const state = this.state;
    const slots = this.match.header.slots.map((slot, index) => {
      const who = { slot: index, team: TEAM[slot.team], role: slot.role, kind: slot.kind };
      if (slot.kind === 'bot') {
        return { ...who, bot: slot.bot, tier: slot.tier };
      }
      return { ...who, held: this.held[index] };
    });
    return {
      tick: state.tick,
      map: this.world.map.id,
      seed: this.match.header.seed,
      winner: state.winner >= 0 ? TEAM[state.winner] : null,
      winBy: state.winBy || null,
      hash: hashState(state),
      slots,
    };
  }
}

// ------------------------------------------------------------------ observation

/** 'god' sees everything; a slot number sees what that slot's team sees (enemies hidden by the dark). */
export type Viewer = 'god' | number;
export type ObserveFormat = 'json' | 'ascii';

/** Read an `--as` value against a state: "god" or one of its slots. */
export function parseViewer(value: string | number | undefined, state: State): Viewer {
  if (value === undefined || value === 'god') {
    return 'god';
  }
  const slot = Number(value);
  if (!Number.isInteger(slot) || !state.players[slot]) {
    throw new Error(`--as takes god or a slot 0-${state.players.length - 1}, not ${value}`);
  }
  return slot;
}

/** The team a viewer sees as; -1 for 'god' (which is what visibleTo takes for "everything"). */
export function viewerTeam(state: State, viewer: Viewer): number {
  return viewer === 'god' ? -1 : state.players[viewer].team;
}

/** The full state as JSON, with players the viewer cannot see reduced to {slot, team, role, hidden}. */
export function observeJson(state: State, world: World, viewer: Viewer = 'god') {
  const team = viewerTeam(state, viewer);
  const players = state.players.map((player) => {
    if (visibleTo(state, world, team, player)) {
      return player;
    }
    return { slot: player.slot, team: player.team, role: player.role, hidden: true };
  });
  return {
    as: viewer,
    tick: state.tick,
    map: world.map.id,
    dark: isDark(state, world),
    winner: state.winner >= 0 ? TEAM[state.winner] : null,
    winBy: state.winBy || null,
    progress: progress(state, world),
    state: { ...state, players },
  };
}

/** The compact ASCII observation (src/sim/observe.ts), without the players the viewer cannot see. */
export function observeAsciiAs(state: State, world: World, viewer: Viewer = 'god'): string {
  const full = observeAscii(state, world);
  const team = viewerTeam(state, viewer);
  const hiddenSlots = state.players
    .filter((player) => !visibleTo(state, world, team, player))
    .map((player) => player.slot);
  if (hiddenSlots.length === 0) {
    return full;
  }
  // The grid is drawn from a copy in which the hidden players are not alive (so they are not on it); the
  // lines under the grid come from the real state, with the hidden players' lines blanked.
  const seen = cloneState(state);
  for (const slot of hiddenSlots) {
    seen.players[slot].alive = false;
  }
  const gridRows = world.map.tiles.length;
  const grid = observeAscii(seen, world).split('\n').slice(0, gridRows);
  const statusLines = full
    .split('\n')
    .slice(gridRows)
    .map((line) => {
      const slot = Number(/^slot (\d+) /.exec(line)?.[1] ?? -1);
      if (!hiddenSlots.includes(slot)) {
        return line;
      }
      return `slot ${slot} ${TEAM[state.players[slot].team]} hidden (dark)`;
    });
  const viewerLine = `seen as slot ${viewer} (${TEAM[state.players[Number(viewer)].team]})`;
  return [...grid, ...statusLines, viewerLine].join('\n');
}

/** An observation as text: JSON or the ASCII grid. */
export function observe(state: State, world: World, viewer: Viewer, format: ObserveFormat): string {
  if (format === 'json') {
    return JSON.stringify(observeJson(state, world, viewer));
  }
  return observeAsciiAs(state, world, viewer);
}
