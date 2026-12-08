// The replay verbs (AGENTS.md §5) on a recorded match log: load (verify + summary), seek and diff. Used by
// the CLI and the MCP server.
import fs from 'node:fs';
import zlib from 'node:zlib';
import diff from 'microdiff';
import { z } from 'zod';
import { parseLog, Replayer, verify } from '../src/net/replay';
import { TEAM, hashState } from '../src/sim/sim';

// Hand-rolled on purpose: node:zlib has no "gunzip if gzipped" call, and going by the two gzip magic bytes
// (RFC 1952) reads a log whatever its file name is. The relay stores .ndjson.gz; tools write .ndjson.
const GZIP_MAGIC = [0x1f, 0x8b];

/** Read a match log, gzipped or not. */
export function readLog(file: string): string {
  const bytes = fs.readFileSync(file);
  const gzipped = bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];
  return (gzipped ? zlib.gunzipSync(bytes) : bytes).toString('utf8');
}

const eventLineSchema = z.object({ t: z.literal('ev'), e: z.string() });
const endLineSchema = z.object({ t: z.literal('end'), tick: z.number(), winner: z.string(), by: z.string() });

/** Verify every hash of a log and say what the log is: header, slots, length, markers, event counts. */
export function replayLoad(text: string) {
  const log = parseLog(text);
  const header = log.header;
  const eventCounts: Record<string, number> = {};
  let end: { tick: number; winner: string; by: string } | null = null;
  let lineCount = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    lineCount++;
    const parsed: unknown = JSON.parse(line);
    const event = eventLineSchema.safeParse(parsed);
    if (event.success) {
      eventCounts[event.data.e] = (eventCounts[event.data.e] ?? 0) + 1;
    }
    const endLine = endLineSchema.safeParse(parsed);
    if (endLine.success) {
      end = { tick: endLine.data.tick, winner: endLine.data.winner, by: endLine.data.by };
    }
  }
  const slots = header.slots.map((slot, index) => {
    const who = { slot: index, team: TEAM[slot.team], role: slot.role, kind: slot.kind };
    return slot.kind === 'bot' ? { ...who, bot: slot.bot, tier: slot.tier } : who;
  });
  return {
    verify: verify(text),
    header: {
      sim: header.sim,
      tuning: header.tuning,
      tuningHash: header.tuningHash,
      map: header.map,
      seed: header.seed,
      platform: header.platform,
      app: header.app,
      commit: header.commit,
      created: header.created,
    },
    slots,
    lines: lineCount,
    lastTick: log.lastTick,
    seconds: Math.round(log.lastTick / 60),
    end,
    markers: log.markers,
    events: eventCounts,
  };
}

/** A replayer of `text` moved to `tick`: its `s` and `w` are the state and world there. */
export function replaySeek(text: string, tick: number): Replayer {
  const replayer = new Replayer(parseLog(text));
  replayer.seek(Math.max(0, tick));
  return replayer;
}

export interface FieldDiff {
  /** dotted path of the field, e.g. "players.3.x" */
  path: string;
  a: unknown;
  b: unknown;
}

const MAX_DIFF_FIELDS = 200;

/** Every leaf that differs between two JSON values (microdiff), as {path, a, b}; at most 200 of them. */
export function fieldDiff(a: object, b: object): FieldDiff[] {
  return diff(a, b)
    .slice(0, MAX_DIFF_FIELDS)
    .map((change) => ({
      path: change.path.join('.'),
      a: change.type === 'CREATE' ? undefined : change.oldValue,
      b: change.type === 'REMOVE' ? undefined : change.value,
    }));
}

/** First tick at which two logs' states differ, with the fields that differ and the inputs of that tick. */
export function replayDiff(textA: string, textB: string) {
  const logA = parseLog(textA);
  const logB = parseLog(textB);
  const replayA = new Replayer(logA);
  const replayB = new Replayer(logB);
  const endA = logA.end?.tick ?? logA.lastTick;
  const endB = logB.end?.tick ?? logB.lastTick;
  const lastSharedTick = Math.min(endA, endB);

  const differs = () => hashState(replayA.s) !== hashState(replayB.s);
  let divergedAt: number | null = differs() ? 0 : null;
  while (divergedAt === null && replayA.s.tick < lastSharedTick) {
    const bothOver = replayA.s.winner >= 0 && replayB.s.winner >= 0;
    if (bothOver) {
      break;
    }
    const tick = replayA.s.tick + 1;
    if (replayA.s.winner < 0) {
      replayA.stepOnce();
    }
    if (replayB.s.winner < 0) {
      replayB.stepOnce();
    }
    if (differs()) {
      divergedAt = tick;
    }
  }

  const summary = {
    identical: divergedAt === null && endA === endB,
    divergedAt,
    comparedThrough: divergedAt ?? replayA.s.tick,
    endA,
    endB,
    header: fieldDiff(logA.header, logB.header),
  };
  if (divergedAt === null) {
    return summary;
  }
  return {
    ...summary,
    inputsAtTick: { a: logA.inputs.get(divergedAt) ?? [], b: logB.inputs.get(divergedAt) ?? [] },
    diff: fieldDiff(replayA.s, replayB.s),
  };
}
