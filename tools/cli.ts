// Agent CLI (AGENTS.md §5).   npm run cli -- <command> [options]      npm run cli -- help
// The MCP server (npm run mcp) has the same verbs. Arguments are parsed with node:util parseArgs from the
// options each command declares below; `<command> --help` prints them, and an unknown flag is an error.
//
// A headless match is kept between calls in a session file (--session, default .lanternfall/session.ndjson).
// `replay load` remembers its log (in .lanternfall/replay.json) for the replay calls that follow.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { z } from 'zod';
import { lineup } from '../src/net/match';
import { parseLog, Replayer, verify } from '../src/net/replay';
import { observeAscii } from '../src/sim/observe';
import type { State } from '../src/sim/sim';
import type { World } from '../src/sim/world';
import { Session, observe, parseInputs, parseMaps, parseMask, parseTiers, parseViewer } from './session';
import { readLog, replayDiff, replayLoad, replaySeek } from './replay-tools';
import { parseRoster, tournament, tuneSweep } from './tournament';
import { parseLineup } from './tune-sweep';

const STATE_DIR = '.lanternfall';
const DEFAULT_SESSION = path.join(STATE_DIR, 'session.ndjson');
const REPLAY_REF = path.join(STATE_DIR, 'replay.json');
const replayRefSchema = z.object({ log: z.string() });

// ------------------------------------------------------------------ declared options

interface OptionSpec {
  type: 'string' | 'boolean';
  help: string;
  multiple?: boolean;
}
type OptionSpecs = Record<string, OptionSpec>;

const MAP: OptionSpecs = { map: { type: 'string', help: 'map id (default night_garden)' } };
const SEED: OptionSpecs = { seed: { type: 'string', help: 'match seed (default 1)' } };
const SIZE: OptionSpecs = { size: { type: 'string', help: 'players per team, 1-5 (default 5)' } };
const TIERS: OptionSpecs = { tiers: { type: 'string', help: 'bot skill per team, e.g. gold,bronze' } };
const SESSION: OptionSpecs = {
  session: { type: 'string', help: `session file (default ${DEFAULT_SESSION})` },
};
const LOG: OptionSpecs = { log: { type: 'string', help: 'match log, .ndjson or .ndjson.gz' } };
const VIEW: OptionSpecs = {
  as: { type: 'string', help: 'god (default) or a slot number: what that slot’s team sees' },
  format: { type: 'string', help: 'ascii (default), json or png' },
  out: { type: 'string', help: 'where --format png writes (default .lanternfall/frame-<tick>.png)' },
};
const TOURNAMENT: OptionSpecs = {
  roster: { type: 'string', help: 'all, or personality ids: forager,harrier,... (default: usual line-ups)' },
  games: { type: 'string', help: 'matches per map (default 40)' },
  maps: { type: 'string', help: 'all, or map ids joined by commas' },
  ...MAP,
  ...SIZE,
  ...SEED,
  ...TIERS,
  lineup: { type: 'string', help: 'default, or human: gold Matriarchs and fight-minded Glimmers' },
  verbose: { type: 'boolean', help: 'print a line per match' },
};

/** The parsed flags of one command, read by name with the type each one should have. */
class Flags {
  constructor(
    private values: Record<string, string | boolean | (string | boolean)[] | undefined>,
    readonly positionals: string[],
  ) {}

  text(name: string): string | undefined {
    const value = this.values[name];
    return typeof value === 'string' ? value : undefined;
  }

  required(name: string): string {
    const value = this.text(name);
    if (value === undefined) {
      throw new Error(`--${name} is required`);
    }
    return value;
  }

  number(name: string): number | undefined {
    const value = this.text(name);
    if (value === undefined) {
      return undefined;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      throw new Error(`--${name} takes a number, not ${value}`);
    }
    return parsed;
  }

  has(name: string): boolean {
    return this.values[name] === true;
  }

  list(name: string): string[] {
    const value = this.values[name];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  }
}

// ------------------------------------------------------------------ helpers

function print(value: unknown): void {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 1));
}

function sessionFile(flags: Flags): string {
  return flags.text('session') ?? DEFAULT_SESSION;
}

/** The text of the log `replay load` remembered, unless --log names another. */
function currentLogText(flags: Flags): string {
  const named = flags.text('log');
  if (named) {
    return readLog(named);
  }
  if (!fs.existsSync(REPLAY_REF)) {
    throw new Error('no log loaded: run `replay load <log>` first, or pass --log');
  }
  const reference = replayRefSchema.parse(JSON.parse(fs.readFileSync(REPLAY_REF, 'utf8')));
  return readLog(reference.log);
}

/** Print an observation of `state`, or render it to a PNG with the real renderer. */
async function show(logText: string, state: State, world: World, flags: Flags): Promise<void> {
  const viewer = parseViewer(flags.text('as'), state);
  const format = flags.text('format') ?? 'ascii';
  if (format === 'json' || format === 'ascii') {
    print(observe(state, world, viewer, format));
    return;
  }
  if (format !== 'png') {
    throw new Error(`--format takes ascii, json or png, not ${format}`);
  }
  const { renderLog } = await import('./render');
  const out = flags.text('out') ?? path.join(STATE_DIR, `frame-${state.tick}.png`);
  print(await renderLog(logText, { from: state.tick, out, as: viewer }));
}

function runTournament(flags: Flags): void {
  const result = tournament({
    games: flags.number('games'),
    size: flags.number('size'),
    seed: flags.number('seed'),
    tiers: parseTiers(flags.text('tiers')),
    maps: parseMaps(flags.text('maps') ?? flags.text('map')),
    roster: parseRoster(flags.text('roster')),
    lineup: parseLineup(flags.text('lineup')),
    onGame: flags.has('verbose') ? (line) => console.log(line) : undefined,
  });
  print(result);
}

// ------------------------------------------------------------------ commands

interface Command {
  summary: string;
  /** names of the positional arguments, for the usage line */
  positionals?: string[];
  options: OptionSpecs;
  run: (flags: Flags) => void | Promise<void>;
}

const commands: Record<string, Command> = {
  'match new': {
    summary: 'start a headless match in the session file',
    options: {
      ...MAP,
      ...SEED,
      ...SIZE,
      slots: {
        type: 'string',
        help: '"dusk:bot/forager,dusk:human,dawn:bot,dawn:bot@gold" (instead of --size)',
      },
      ...TIERS,
      ...SESSION,
    },
    run(flags) {
      const session = Session.create({
        map: flags.text('map'),
        seed: flags.number('seed'),
        size: flags.number('size'),
        slots: flags.text('slots'),
        tiers: parseTiers(flags.text('tiers')),
      });
      session.save(sessionFile(flags));
      print({ session: sessionFile(flags), ...session.status() });
    },
  },

  'match step': {
    summary: 'advance the session match; prints the events',
    options: {
      ticks: { type: 'string', help: 'ticks to advance, 60 per second (default 1)' },
      inputs: { type: 'string', help: 'file of {tick,slot,b} lines for human slots (a match log works)' },
      ...SESSION,
    },
    run(flags) {
      const session = Session.load(sessionFile(flags));
      const inputsFile = flags.text('inputs');
      const inputs = inputsFile ? parseInputs(readLog(inputsFile)) : [];
      const result = session.step(flags.number('ticks') ?? 1, inputs);
      session.save(sessionFile(flags));
      const { tick, winner, winBy, hash, events } = result;
      print({ tick, winner, winBy, hash, events });
    },
  },

  'match observe': {
    summary: 'the session match now: ASCII grid, JSON, or a rendered PNG',
    options: { ...VIEW, ...SESSION },
    async run(flags) {
      const session = Session.load(sessionFile(flags));
      await show(session.log(), session.state, session.world, flags);
    },
  },

  'match act': {
    summary: 'a human slot holds this input mask until the next act',
    options: {
      slot: { type: 'string', help: 'the human slot' },
      mask: { type: 'string', help: 'a number (18) or button names (R+JUMP)' },
      ...SESSION,
    },
    run(flags) {
      const session = Session.load(sessionFile(flags));
      const slot = Number(flags.required('slot'));
      const mask = parseMask(flags.required('mask'));
      session.act(slot, mask);
      session.save(sessionFile(flags));
      print({ tick: session.state.tick, slot, mask });
    },
  },

  match: {
    summary: 'one shot: play a whole bot match and print the final state',
    options: {
      ...MAP,
      ...SEED,
      ...SIZE,
      ...TIERS,
      ticks: { type: 'string', help: 'stop after this many ticks (default 8 minutes)' },
      every: { type: 'string', help: 'also print the state every N ticks' },
      out: { type: 'string', help: 'write the match log here' },
    },
    run(flags) {
      const maxTicks = flags.number('ticks') ?? 60 * 60 * 8;
      const every = flags.number('every') ?? 0;
      const session = Session.create({
        map: flags.text('map'),
        seed: flags.number('seed'),
        size: flags.number('size'),
        tiers: parseTiers(flags.text('tiers')),
      });
      while (session.state.winner < 0 && session.state.tick < maxTicks) {
        session.step(1);
        if (every > 0 && session.state.tick % every === 0) {
          console.log(`${observeAscii(session.state, session.world)}\n`);
        }
      }
      console.log(observeAscii(session.state, session.world));
      const out = flags.text('out');
      if (out) {
        fs.writeFileSync(out, session.log());
        console.log(`log -> ${out} (${session.match.log.length} lines)`);
      }
    },
  },

  observe: {
    summary: 'one shot: ASCII state at a tick of a recorded match',
    options: { ...LOG, tick: { type: 'string', help: 'the tick (default: the last one)' } },
    run(flags) {
      const log = parseLog(readLog(flags.required('log')));
      const replayer = new Replayer(log);
      replayer.seek(flags.number('tick') ?? log.lastTick);
      console.log(observeAscii(replayer.s, replayer.w));
    },
  },

  'replay load': {
    summary: 'verify every hash of a log, summarise it, and remember it for seek/render',
    positionals: ['log'],
    options: LOG,
    run(flags) {
      const file = flags.positionals[0] ?? flags.required('log');
      const result = replayLoad(readLog(file));
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(REPLAY_REF, JSON.stringify({ log: path.resolve(file) }));
      print({ log: file, ...result });
      process.exitCode = result.verify.ok ? 0 : 1;
    },
  },

  'replay seek': {
    summary: 'the state of the loaded log at a tick',
    positionals: ['tick'],
    options: { ...LOG, tick: { type: 'string', help: 'the tick (or give it as the argument)' }, ...VIEW },
    async run(flags) {
      const tick = Number(flags.positionals[0] ?? flags.required('tick'));
      if (!Number.isInteger(tick) || tick < 0) {
        throw new Error('replay seek <tick>: a tick number');
      }
      const text = currentLogText(flags);
      const replayer = replaySeek(text, tick);
      await show(text, replayer.s, replayer.w, flags);
    },
  },

  'replay diff': {
    summary: 'first tick where two logs’ states differ, field by field (exit 1 if they differ)',
    positionals: ['logA', 'logB'],
    options: {},
    run(flags) {
      const [fileA, fileB] = flags.positionals;
      if (!fileA || !fileB) {
        throw new Error('replay diff <logA> <logB>');
      }
      const result = replayDiff(readLog(fileA), readLog(fileB));
      print(result);
      process.exitCode = result.identical ? 0 : 1;
    },
  },

  'replay render': {
    summary: 'render ticks of the loaded log with the real renderer, headless',
    options: {
      ...LOG,
      from: { type: 'string', help: 'first tick (default 0)' },
      to: { type: 'string', help: 'last tick (default: just --from)' },
      every: { type: 'string', help: 'ticks between frames (default 60 for PNGs, 2 for .mp4)' },
      out: { type: 'string', help: 'frame.png or clip.mp4 (default .lanternfall/frame-<from>.png)' },
      as: VIEW.as,
    },
    async run(flags) {
      const text = currentLogText(flags);
      const from = flags.number('from') ?? 0;
      const viewer = parseViewer(flags.text('as'), replaySeek(text, 0).s);
      const { renderLog } = await import('./render');
      const result = await renderLog(text, {
        from,
        to: flags.number('to'),
        every: flags.number('every'),
        out: flags.text('out') ?? path.join(STATE_DIR, `frame-${from}.png`),
        as: viewer,
      });
      print(result);
    },
  },

  replay: {
    summary: 'one shot: verify every hash in a log',
    options: LOG,
    run(flags) {
      const result = verify(readLog(flags.required('log')));
      console.log(JSON.stringify(result));
      process.exitCode = result.ok ? 0 : 1;
    },
  },

  'bots tournament': {
    summary: 'bot vs bot matches at full speed, with stats',
    options: TOURNAMENT,
    run: runTournament,
  },

  tournament: {
    summary: 'the same as bots tournament',
    options: TOURNAMENT,
    run: runTournament,
  },

  'tune sweep': {
    summary: 'bot matches under tuning overrides, scored against data/balance-targets.json',
    options: {
      param: { type: 'string', help: 'a tuning key, e.g. pod.regrowTicks' },
      range: { type: 'string', help: 'from:to:step (600:1200:300) or a list (600,900,1200)' },
      target: {
        type: 'string',
        help: 'call out one target: a win condition, median, comeback, "first blood"',
      },
      set: {
        type: 'string',
        multiple: true,
        help: 'a whole config, e.g. "pod.regrowTicks=900,hearth.socketsBase=12"',
      },
      games: { type: 'string', help: 'matches per map (default 8)' },
      maps: { type: 'string', help: 'all (default), or map ids joined by commas' },
      size: { type: 'string', help: 'players per team (default 4)' },
      seed: { type: 'string', help: 'first seed (default 300)' },
      lineup: { type: 'string', help: 'default, or human: gold Matriarchs and fight-minded Glimmers' },
    },
    run(flags) {
      const sets = flags.list('set');
      if (!flags.text('param') && sets.length === 0) {
        throw new Error('tune sweep needs --param with --range, or --set');
      }
      const report = tuneSweep({
        param: flags.text('param'),
        range: flags.text('range'),
        target: flags.text('target'),
        sets,
        games: flags.number('games'),
        size: flags.number('size'),
        seed: flags.number('seed'),
        maps: flags.text('maps'),
        lineup: parseLineup(flags.text('lineup')),
      });
      console.log(report);
    },
  },

  slots: {
    summary: 'show the bot line-up for a seed',
    options: { ...SEED, ...SIZE, ...TIERS },
    run(flags) {
      const slots = lineup(
        flags.number('seed') ?? 1,
        flags.number('size') ?? 5,
        [],
        parseTiers(flags.text('tiers')),
      );
      console.log(JSON.stringify(slots, null, 1));
    },
  },
};

// ------------------------------------------------------------------ help and dispatch

function usageLine(name: string, command: Command): string {
  const positionals = (command.positionals ?? []).map((positional) => ` <${positional}>`).join('');
  return `${name}${positionals}`;
}

function commandHelp(name: string, command: Command): string {
  const lines = [`npm run cli -- ${usageLine(name, command)} [options]`, `  ${command.summary}`, ''];
  for (const [option, spec] of Object.entries(command.options)) {
    const flag = spec.type === 'boolean' ? `--${option}` : `--${option} <value>`;
    lines.push(`  ${flag.padEnd(20)} ${spec.help}${spec.multiple ? ' (repeatable)' : ''}`);
  }
  lines.push(`  ${'--help'.padEnd(20)} this text`);
  return lines.join('\n');
}

function overview(): string {
  const lines = ['Agent CLI (AGENTS.md §5).  npm run cli -- <command> [options]', ''];
  for (const [name, command] of Object.entries(commands)) {
    lines.push(`  ${usageLine(name, command).padEnd(26)} ${command.summary}`);
  }
  lines.push('', 'Each command lists its options with --help.');
  return lines.join('\n');
}

/** The command the arguments name ("match new" before "match"), and the arguments after it. */
function findCommand(args: string[]): { name: string; rest: string[] } | null {
  const twoWords = `${args[0]} ${args[1]}`;
  if (commands[twoWords]) {
    return { name: twoWords, rest: args.slice(2) };
  }
  if (args[0] && commands[args[0]]) {
    return { name: args[0], rest: args.slice(1) };
  }
  return null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const wantsOverview = args.length === 0 || ['help', '--help', '-h'].includes(args[0]);
  if (wantsOverview) {
    console.log(overview());
    return;
  }
  const found = findCommand(args);
  if (!found) {
    throw new Error(`unknown command ${args.slice(0, 2).join(' ')}\n\n${overview()}`);
  }
  const command = commands[found.name];
  const options: ParseArgsOptionsConfig = { help: { type: 'boolean', short: 'h' } };
  for (const [option, spec] of Object.entries(command.options)) {
    options[option] = { type: spec.type, multiple: spec.multiple === true };
  }
  const parsed = parseArgs({ args: found.rest, options, allowPositionals: true, strict: true });
  if (parsed.values.help) {
    console.log(commandHelp(found.name, command));
    return;
  }
  const expected = command.positionals?.length ?? 0;
  if (parsed.positionals.length > expected) {
    const extra = parsed.positionals.slice(expected).join(' ');
    throw new Error(`unexpected argument ${extra}; see \`${found.name} --help\``);
  }
  await command.run(new Flags(parsed.values, parsed.positionals));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
