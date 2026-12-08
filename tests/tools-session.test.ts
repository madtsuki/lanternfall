// The agent verbs (AGENTS.md §5) behind the CLI and the MCP server: tools/session.ts, tools/replay-tools.ts,
// tools/tournament.ts, and the CLI across processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import {
  Session,
  ROSTER,
  observeAsciiAs,
  observeJson,
  parseInputs,
  parseMask,
  parseSlots,
} from '../tools/session';
import { readLog, replayDiff, replayLoad, replaySeek } from '../tools/replay-tools';
import { parseRange, tournament, tuneSweep } from '../tools/tournament';
import { verify } from '../src/net/replay';
import { hashState, visibleTo, B } from '../src/sim/sim';
import { MAPS } from '../src/sim/world';

const ASCII_BUDGET_BYTES = 3072;
const SLOTS = 'dusk:bot/forager,dusk:human,dawn:bot,dawn:bot/harrier@gold';
const HUMAN_SLOT = 1;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanternfall-tools-'));

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('slots, masks and ranges parse', () => {
  const slots = parseSlots(SLOTS, 7);
  assert.deepEqual(
    slots.map((slot) => [slot.team, slot.role, slot.kind]),
    [
      [0, 'matriarch', 'bot'],
      [0, 'glimmer', 'human'],
      [1, 'matriarch', 'bot'],
      [1, 'glimmer', 'bot'],
    ],
  );
  assert.equal(slots[0].bot, 'forager');
  assert.equal(slots[3].bot, 'harrier');
  assert.equal(slots[3].tier, 'gold');
  assert.ok(slots[2].bot, "a bot with no personality gets the seed's pick");
  assert.throws(() => parseSlots('dusk:bot', 1), /dawn has no players/);
  assert.throws(() => parseSlots('dusk:bot/nobody,dawn:bot', 1), /unknown bot/);

  assert.equal(parseMask('R+JUMP'), B.R | B.JUMP);
  assert.equal(parseMask('18'), 18);
  assert.equal(parseMask(18), 18);
  assert.throws(() => parseMask('FLY'), /unknown button/);

  assert.deepEqual(parseRange('600:1200:300'), [600, 900, 1200]);
  assert.deepEqual(parseRange('1,2.5'), [1, 2.5]);
  assert.throws(() => parseRange('a,b'), /bad range/);

  const logLines = '{"t":"header"}\n{"t":"input","tick":3,"slot":1,"b":2}\n{"t":"hash","tick":60,"h":"x"}';
  assert.deepEqual(parseInputs(logLines), [{ tick: 3, slot: 1, b: 2 }]);
  assert.deepEqual(parseInputs('[{"tick":5,"slot":0,"b":16}]'), [{ tick: 5, slot: 0, b: 16 }]);
  assert.throws(() => parseInputs('[{"tick":"soon","slot":0,"b":16}]'), 'a malformed input line is rejected');
});

test('a session survives save and load: same state, and its log verifies', () => {
  const original = Session.create({ map: 'hollow_oak', seed: 7, slots: SLOTS });
  original.act(HUMAN_SLOT, parseMask('R+JUMP'));
  original.step(250);

  // rebuilt by replaying, bots included
  const rebuilt = Session.parse(original.text());
  assert.equal(hashState(rebuilt.state), hashState(original.state));
  assert.deepEqual(rebuilt.held, original.held, 'the human slot still holds its mask');

  // both carry on identically, in one go or call by call
  const turnLeft = [{ tick: 400, slot: HUMAN_SLOT, b: B.L }];
  original.step(350, turnLeft);
  rebuilt.step(100);
  const rebuiltAgain = Session.parse(rebuilt.text());
  rebuiltAgain.step(250, turnLeft);
  assert.equal(rebuiltAgain.state.tick, 600);
  assert.equal(hashState(rebuiltAgain.state), hashState(original.state));
  assert.equal(rebuiltAgain.log(), original.log(), 'the logs are the same match');
  assert.equal(rebuiltAgain.held[HUMAN_SLOT], B.L);

  const verified = verify(original.log());
  assert.ok(
    verified.ok && verified.checked >= 10,
    `session log does not verify: ${JSON.stringify(verified)}`,
  );
  assert.throws(() => original.act(0, 1), /not a human slot/);
  const tampered = original.text().replace(/"b":18/, '"b":17');
  assert.throws(() => Session.parse(tampered), /does not rebuild/);
});

test('observe: a slot sees what its team sees; god sees everything; ASCII fits 3 KB', () => {
  for (const map of Object.keys(MAPS)) {
    const session = Session.create({ map, seed: 5, size: 5 });
    const bytes = Buffer.byteLength(observeAsciiAs(session.state, session.world));
    assert.ok(bytes < ASCII_BUDGET_BYTES, `${map}: ASCII is ${bytes} bytes at tick 0`);
  }

  // play into the dark until someone on Dawn is out of Dusk's sight (a few seeds: whether a bot match reaches the
  // dark before it ends depends on how the bots play, which is not what this test is about)
  let session = Session.create({ seed: 5, size: 5 });
  let hiddenSlot = -1;
  for (let seed = 5; hiddenSlot < 0 && seed < 15; seed++) {
    session = Session.create({ seed, size: 5 });
    const { state, world } = session;
    while (hiddenSlot < 0 && state.winner < 0 && state.tick < 60 * 60 * 4) {
      session.step(10);
      hiddenSlot = state.players.findIndex(
        (player) => player.alive && player.team === 1 && !visibleTo(state, world, 0, player),
      );
    }
  }
  const { state, world } = session;
  assert.ok(hiddenSlot >= 0, 'nobody was ever hidden by the dark');

  const asGod = observeJson(state, world, 'god');
  const asDusk = observeJson(state, world, 0);
  const asItself = observeJson(state, world, hiddenSlot);
  assert.ok('x' in asGod.state.players[hiddenSlot]);
  assert.deepEqual(asDusk.state.players[hiddenSlot], {
    slot: hiddenSlot,
    team: 1,
    role: state.players[hiddenSlot].role,
    hidden: true,
  });
  assert.ok('x' in asItself.state.players[hiddenSlot], 'its own team sees it');
  const duskPlayers = asDusk.state.players.filter((player) => player.team === 0);
  assert.ok(
    duskPlayers.every((player) => 'x' in player),
    'a team always sees itself',
  );

  const duskAscii = observeAsciiAs(state, world, 0);
  const godAscii = observeAsciiAs(state, world, 'god');
  assert.match(duskAscii, new RegExp(`^slot ${hiddenSlot} dawn hidden \\(dark\\)$`, 'm'));
  assert.doesNotMatch(godAscii, /hidden/);
  assert.ok(
    Buffer.byteLength(duskAscii) < ASCII_BUDGET_BYTES,
    `ASCII is ${Buffer.byteLength(duskAscii)} bytes`,
  );
  assert.equal(
    duskAscii.split('\n').length,
    godAscii.split('\n').length + 1,
    'one extra line: who is looking',
  );
});

test('replay: load reads gzip, seek lands on the tick, diff finds the first diverging tick', () => {
  const shared = Session.create({ seed: 9, slots: 'dusk:bot,dusk:human,dawn:bot,dawn:bot' });
  shared.step(299);
  const idle = Session.parse(shared.text());
  const running = Session.parse(shared.text());
  // the only difference: the human slot runs right from tick 300
  running.act(HUMAN_SLOT, B.R);
  idle.step(301);
  running.step(301);
  const idleFile = path.join(tempDir, 'idle.ndjson.gz');
  const runningFile = path.join(tempDir, 'running.ndjson');
  fs.writeFileSync(idleFile, zlib.gzipSync(idle.log()));
  fs.writeFileSync(runningFile, running.log());

  const summary = replayLoad(readLog(idleFile));
  assert.ok(summary.verify.ok);
  assert.equal(summary.lastTick, 600);
  assert.equal(summary.slots.length, 4);
  assert.equal(summary.header.seed, 9);
  assert.equal(replaySeek(readLog(idleFile), 450).s.tick, 450);
  assert.equal(hashState(replaySeek(readLog(idleFile), 600).s), hashState(idle.state));

  const difference = replayDiff(readLog(idleFile), readLog(runningFile));
  assert.equal(difference.identical, false);
  assert.equal(difference.divergedAt, 300);
  assert.deepEqual(difference.header, []);
  assert.ok('diff' in difference, 'a divergence comes with its field diff');
  assert.deepEqual(difference.inputsAtTick, { a: [], b: [{ slot: HUMAN_SLOT, b: B.R }] });
  assert.ok(difference.diff.length > 0, 'no differing fields reported');
  const otherPaths = difference.diff.filter((field) => !field.path.startsWith(`players.${HUMAN_SLOT}.`));
  assert.deepEqual(otherPaths, [], 'only the human slot differs on the first tick');
  for (const field of difference.diff) {
    assert.notDeepEqual(field.a, field.b, `${field.path} is reported but equal`);
  }

  const same = replayDiff(readLog(idleFile), idle.log());
  assert.equal(same.identical, true);
  assert.equal(same.divergedAt, null);
  assert.equal(same.comparedThrough, 600);
});

test('bots tournament: a roster plays every personality and reports stats', () => {
  const result = tournament({
    games: 2,
    size: 3,
    maps: ['night_garden', 'rootfall'],
    roster: ROSTER,
    tiers: ['gold', 'bronze'],
  });
  assert.equal(result.games, 4);
  const totalShare = Object.values(result.winShare).reduce((sum, share) => sum + share, 0);
  assert.equal(totalShare.toFixed(1), '1.0');
  assert.equal(result.teamWins.dusk + result.teamWins.dawn, 4, 'every match ends');
  const played = Object.keys(result.botWinRate);
  assert.ok(played.length >= 6, `only ${played} played`);
  assert.ok(played.every((bot) => ROSTER.includes(bot)));
  assert.ok(Array.isArray(result.targetMisses));
});

test('tune sweep: one config per value, each scored against the targets', () => {
  const report = tuneSweep({
    param: 'pod.regrowTicks',
    range: '600,900',
    target: 'median',
    games: 1,
    size: 2,
    maps: 'night_garden',
  });
  assert.match(report, /^\[pod\.regrowTicks=600\] {2}1 matches \(1 maps x 1, 2v2\)$/m);
  assert.match(report, /^\[pod\.regrowTicks=900\]/m);
  assert.match(report, /^target median:\n {2}\[pod\.regrowTicks=600\] {2}(met|MISSES median \d+s)$/m);
  assert.throws(() => tuneSweep({ param: 'pod.noSuchKey', range: '1' }), /unknown tuning key/);
});

test('cli: a match persists between one-shot processes; unknown flags are errors', () => {
  const sessionFile = path.join(tempDir, 'cli', 'session.ndjson');
  const cliPath = path.join(import.meta.dirname, '..', 'tools', 'cli.ts');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cliPath, ...args], {
      encoding: 'utf8',
      cwd: tempDir,
    });
  const cli = (...args: string[]) => {
    const result = run(...args, '--session', sessionFile);
    assert.equal(result.status, 0, `cli ${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  };

  const created = JSON.parse(cli('match', 'new', '--map', 'rootfall', '--seed', '3', '--slots', SLOTS));
  assert.equal(created.tick, 0);
  const acted = JSON.parse(cli('match', 'act', '--slot', '1', '--mask', 'L+JUMP'));
  assert.deepEqual(acted, { tick: 0, slot: HUMAN_SLOT, mask: B.L | B.JUMP });
  cli('match', 'step', '--ticks', '90');
  const stepped = JSON.parse(cli('match', 'step', '--ticks', '90'));

  const expected = Session.create({ map: 'rootfall', seed: 3, slots: SLOTS });
  expected.act(HUMAN_SLOT, B.L | B.JUMP);
  expected.step(180);
  assert.equal(stepped.tick, 180);
  assert.equal(stepped.hash, hashState(expected.state));
  const expectedAscii = observeAsciiAs(expected.state, expected.world, HUMAN_SLOT);
  assert.equal(cli('match', 'observe', '--as', '1').trimEnd(), expectedAscii);
  assert.equal(JSON.parse(cli('match', 'observe', '--format', 'json')).tick, 180);

  // the session file is itself a log the replay verbs read
  const loaded = JSON.parse(run('replay', 'load', sessionFile).stdout);
  assert.ok(loaded.verify.ok);
  assert.equal(loaded.lastTick, 180);
  assert.match(run('replay', 'seek', '120').stdout, /^tick 120 /m);

  const unknownFlag = run('match', 'step', '--tiks', '5');
  assert.equal(unknownFlag.status, 1);
  assert.match(unknownFlag.stderr, /Unknown option '--tiks'/);
  const help = run('match', 'step', '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--ticks <value>/);
  assert.equal(run('nonsense').status, 1);
});
