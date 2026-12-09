// MCP server for agents (AGENTS.md §5): the CLI's verbs as tools, over stdio.   npm run mcp
// Built on the official SDK (@modelcontextprotocol/sdk); each tool's input is a zod schema. Matches and
// loaded replays live in memory for the life of the process. stdout carries only protocol messages.
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { APP_VERSION } from '../src/version';
import type { State } from '../src/sim/sim';
import type { World } from '../src/sim/world';
import {
  Session,
  inputLineSchema,
  parseInputs,
  parseMaps,
  parseMask,
  parseTiers,
  parseViewer,
  observe,
} from './session';
import { readLog, replayDiff, replayLoad, replaySeek } from './replay-tools';
import { parseRoster, tournament, tuneSweep } from './tournament';
import type { PageRenderer } from './render';

/** how many of a step's events go back to the agent (the newest ones); the count is always reported */
const MAX_EVENTS_RETURNED = 200;

const matches = new Map<string, Session>();
let latestMatchId = '';
const replayTexts = new Map<string, string>();
let latestReplayFile = '';
let pageRenderer: PageRenderer | null = null;

// ------------------------------------------------------------------ shared input fields

const matchField = z.string().optional().describe('match id from match_new (default: the latest)');
const logField = z
  .string()
  .optional()
  .describe('path to a match log, .ndjson or .ndjson.gz (default: the one last loaded)');
const viewerField = z
  .union([z.literal('god'), z.number().int().nonnegative()])
  .optional()
  .describe('"god" (everything, the default) or a slot number: what that slot\'s team can see');
const formatField = z
  .enum(['ascii', 'json', 'png'])
  .optional()
  .describe('ascii (default, about 2 KB), json (full state) or png (the real renderer, headless)');
const tiersField = z.string().optional().describe('bot skill per team, e.g. "gold,bronze"');

type Viewing = { as?: 'god' | number; format?: 'ascii' | 'json' | 'png' };

// ------------------------------------------------------------------ helpers

function textResult(value: unknown): CallToolResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }] };
}

function findMatch(id: string | undefined): Session {
  const matchId = id ?? latestMatchId;
  const session = matches.get(matchId);
  if (!session) {
    throw new Error(matchId ? `no match ${matchId}` : 'no match yet: call match_new');
  }
  return session;
}

/** The text of the named log, or of the one last loaded; read once per file. */
function findReplay(log: string | undefined): string {
  const file = log ? path.resolve(log) : latestReplayFile;
  if (!file) {
    throw new Error('no log loaded: call replay_load, or pass log');
  }
  let text = replayTexts.get(file);
  if (text === undefined) {
    text = readLog(file);
    replayTexts.set(file, text);
  }
  latestReplayFile = file;
  return text;
}

/** One headless browser page for the life of the server: opening it costs about a second. */
async function openPageRenderer(): Promise<PageRenderer> {
  if (!pageRenderer) {
    const { PageRenderer } = await import('./render');
    pageRenderer = await PageRenderer.open();
  }
  return pageRenderer;
}

/** An observation of `state` (which is `logText` replayed to its tick) in the asked format. */
async function observation(
  logText: string,
  state: State,
  world: World,
  viewing: Viewing,
): Promise<CallToolResult> {
  const viewer = parseViewer(viewing.as, state);
  const format = viewing.format ?? 'ascii';
  if (format !== 'png') {
    return textResult(observe(state, world, viewer, format));
  }
  const renderer = await openPageRenderer();
  const frame = await renderer.frame(logText, state.tick, viewer);
  return {
    content: [
      { type: 'image', data: frame.png.toString('base64'), mimeType: 'image/png' },
      { type: 'text', text: JSON.stringify({ tick: frame.tick, hash: frame.hash }) },
    ],
  };
}

// ------------------------------------------------------------------ the tools

const server = new McpServer(
  { name: 'lanternfall', version: APP_VERSION },
  {
    instructions:
      'Lanternfall headless matches and replays. Start with match_new, then match_step / match_observe / ' +
      'match_act; replay_load for a recorded log.',
  },
);

server.registerTool(
  'match_new',
  {
    description: 'Start a headless match. Returns its id, the slots and the tick-0 hash.',
    inputSchema: {
      map: z.string().optional(),
      seed: z.number().int().optional(),
      size: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe('players per team when slots is not given (default 5), all bots'),
      slots: z
        .string()
        .optional()
        .describe(
          'e.g. "dusk:bot/forager,dusk:human,dawn:bot,dawn:bot/harrier@gold"; ' +
            'the first entry of each team is its Matriarch',
        ),
      tiers: tiersField,
    },
  },
  async ({ map, seed, size, slots, tiers }) => {
    const session = Session.create({ map, seed, size, slots, tiers: tiers ? parseTiers(tiers) : undefined });
    latestMatchId = `m${matches.size + 1}`;
    matches.set(latestMatchId, session);
    return textResult({ match: latestMatchId, ...session.status() });
  },
);

server.registerTool(
  'match_step',
  {
    description:
      'Advance a match by `ticks` (60 per second). Human slots hold their last match_act mask. ' +
      `Returns the domain events (the last ${MAX_EVENTS_RETURNED} if there are more).`,
    inputSchema: {
      match: matchField,
      ticks: z.number().int().positive(),
      inputs: z
        .array(inputLineSchema)
        .optional()
        .describe('{tick, slot, b} input lines (absolute ticks) for human slots'),
      inputsFile: z.string().optional().describe('the same, from a file'),
    },
  },
  async ({ match, ticks, inputs, inputsFile }) => {
    const fromFile = inputsFile ? parseInputs(readLog(inputsFile)) : [];
    const result = findMatch(match).step(ticks, [...(inputs ?? []), ...fromFile]);
    return textResult({
      tick: result.tick,
      winner: result.winner,
      winBy: result.winBy,
      hash: result.hash,
      eventCount: result.events.length,
      events: result.events.slice(-MAX_EVENTS_RETURNED),
    });
  },
);

server.registerTool(
  'match_observe',
  {
    description: 'The state of a match: a compact ASCII grid, JSON, or a rendered PNG.',
    inputSchema: { match: matchField, as: viewerField, format: formatField },
  },
  async ({ match, as, format }) => {
    const session = findMatch(match);
    return observation(session.log(), session.state, session.world, { as, format });
  },
);

server.registerTool(
  'match_act',
  {
    description:
      'Set the input mask a human slot holds from the next tick on. ' +
      'Buttons: L R U D JUMP ACT START REPORT PING AL AR AU AD.',
    inputSchema: {
      match: matchField,
      slot: z.number().int().nonnegative(),
      mask: z
        .union([z.string(), z.number().int().nonnegative()])
        .describe('a number, or names joined with +, e.g. "R+JUMP"'),
    },
  },
  async ({ match, slot, mask }) => {
    const session = findMatch(match);
    const bits = parseMask(mask);
    session.act(slot, bits);
    return textResult({ tick: session.state.tick, slot, mask: bits });
  },
);

server.registerTool(
  'match_save',
  {
    description: "Write a match's log so far to a file (a normal match log: replay_load verifies it).",
    inputSchema: { match: matchField, out: z.string() },
  },
  async ({ match, out }) => {
    const session = findMatch(match);
    fs.writeFileSync(out, session.log());
    return textResult({ out: path.resolve(out), tick: session.state.tick });
  },
);

server.registerTool(
  'replay_load',
  {
    description:
      'Load a recorded match log: verifies every hash and returns a summary ' +
      '(header, slots, markers, event counts).',
    inputSchema: { log: z.string().describe('path to a match log, .ndjson or .ndjson.gz') },
  },
  async ({ log }) => textResult(replayLoad(findReplay(log))),
);

server.registerTool(
  'replay_seek',
  {
    description: 'The state of a recorded match at a tick (ASCII, JSON or PNG).',
    inputSchema: {
      log: logField,
      tick: z.number().int().nonnegative(),
      as: viewerField,
      format: formatField,
    },
  },
  async ({ log, tick, as, format }) => {
    const text = findReplay(log);
    const replayer = replaySeek(text, tick);
    return observation(text, replayer.s, replayer.w, { as, format });
  },
);

server.registerTool(
  'replay_diff',
  {
    description:
      "First tick where two logs' states diverge, with a field-level diff of the two states " +
      'and the inputs at that tick.',
    inputSchema: { logA: z.string(), logB: z.string() },
  },
  async ({ logA, logB }) => textResult(replayDiff(readLog(logA), readLog(logB))),
);

server.registerTool(
  'replay_render',
  {
    description:
      'Render ticks from..to of a recorded match with the real renderer: one PNG, a PNG sequence, ' +
      'or an .mp4 (needs ffmpeg).',
    inputSchema: {
      log: logField,
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative().optional(),
      every: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('ticks between frames (default 60 for PNGs, 2 for mp4)'),
      out: z.string().describe('frame.png or clip.mp4'),
      as: viewerField,
    },
  },
  async ({ log, from, to, every, out, as }) => {
    const text = findReplay(log);
    const viewer = parseViewer(as, replaySeek(text, 0).s);
    const { renderLog } = await import('./render');
    return textResult(await renderLog(text, { from, to, every, out, as: viewer }));
  },
);

server.registerTool(
  'bots_tournament',
  {
    description:
      'Bot vs bot matches at full speed; returns win-condition shares, match lengths, per-bot win rates ' +
      'and missed balance targets.',
    inputSchema: {
      roster: z
        .string()
        .optional()
        .describe('"all" or personality ids, e.g. "forager,harrier,usurper" (default: each seed\'s line-up)'),
      games: z.number().int().positive().optional().describe('per map (default 40)'),
      maps: z.string().optional().describe('"all" or map ids joined by commas'),
      size: z.number().int().min(1).max(5).optional(),
      seed: z.number().int().optional(),
      tiers: tiersField,
      lineup: z
        .enum(['default', 'human'])
        .optional()
        .describe('"human": gold Matriarchs and fight-minded Glimmers, closer to how people play'),
    },
  },
  async ({ roster, games, maps, size, seed, tiers, lineup }) =>
    textResult(
      tournament({
        games,
        size,
        seed,
        tiers: tiers ? parseTiers(tiers) : undefined,
        maps: parseMaps(maps),
        roster: parseRoster(roster),
        lineup,
      }),
    ),
);

server.registerTool(
  'tune_sweep',
  {
    description:
      'Bot matches under tuning overrides, scored against data/balance-targets.json. ' +
      'Proposes only: a human edits data/tuning.json.',
    inputSchema: {
      param: z.string().describe('a tuning key, e.g. "pod.regrowTicks"'),
      range: z.string().describe('"600:1200:300" (from:to:step) or "600,900,1200"'),
      target: z
        .string()
        .optional()
        .describe('a target to call out: a win condition, "median", "comeback" or "first blood"'),
      games: z.number().int().positive().optional(),
      maps: z.string().optional(),
      size: z.number().int().min(1).max(5).optional(),
      seed: z.number().int().optional(),
      lineup: z
        .enum(['default', 'human'])
        .optional()
        .describe('"human": gold Matriarchs and fight-minded Glimmers, closer to how people play'),
    },
  },
  async (request) => textResult(tuneSweep(request)),
);

// When the client hangs up, close the headless browser so the process can exit.
server.server.onclose = () => {
  void pageRenderer?.close();
};
process.stdin.on('end', () => {
  void server.close();
});
await server.connect(new StdioServerTransport());
