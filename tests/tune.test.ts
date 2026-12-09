// Advanced rules: tuning overrides are cleaned before use, travel in the match header and replay from the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, lineup } from '../src/net/match';
import { verify } from '../src/net/replay';
import { socketsFor, wicksFor } from '../src/sim/sim';
import { TUNING_KNOBS, cleanOverrides, defaultTuning, makeWorld, worldFor } from '../src/sim/world';

test('overrides keep only known knobs, inside their range, on their step, and not the shipped value', () => {
  const clean = cleanOverrides({
    'matriarch.wicks': 99,
    'beetle.speed': 0.30000000000000004,
    'pod.regrowTicks': 1234,
    'hearth.socketsBase': defaultTuning('hearth.socketsBase'),
    'glimmer.run': 50,
    'moonstone.lightTicks': Number.NaN,
    'pod.startSeeds': 'two',
  });
  assert.deepEqual(clean, { 'matriarch.wicks': 12, 'beetle.speed': 0.3, 'pod.regrowTicks': 1260 });
  for (const junk of [null, 'x', 7, [1, 2]]) {
    assert.deepEqual(cleanOverrides(junk), {});
  }
});

test('every knob names a number in data/tuning.json that sits inside its own range', () => {
  for (const knob of TUNING_KNOBS) {
    const shipped = defaultTuning(knob.key);
    assert.equal(typeof shipped, 'number', knob.key);
    assert.ok(shipped >= knob.min && shipped <= knob.max, `${knob.key} ${shipped} is outside its range`);
    assert.deepEqual(cleanOverrides({ [knob.key]: shipped }), {}, `${knob.key} is off its step`);
  }
});

test('no overrides is the shipped world; overrides change the rules and the tuning hash', () => {
  assert.equal(worldFor('night_garden', {}).tuningHash, makeWorld('night_garden').tuningHash);
  const slots = lineup(5, 3);
  const world = worldFor('night_garden', { 'matriarch.wicks': 9, 'hearth.socketsBase': 4 });
  assert.notEqual(world.tuningHash, makeWorld('night_garden').tuningHash);
  assert.equal(wicksFor(world, slots, 0), 9);
  assert.equal(socketsFor(world, slots, 0), 4 + 2 * defaultTuning('hearth.socketsPerGlimmer'));
});

test('a match with overrides carries them in its header and its log replays', () => {
  const overrides = { 'matriarch.wicks': 2, 'beetle.speed': 0.4, 'pod.regrowTicks': 600 };
  const match = Match.create(21, lineup(21, 3), 'node', 'night_garden', overrides);
  assert.deepEqual(match.header.tune, overrides);
  while (match.s.winner < 0 && match.s.tick < 36000) {
    match.tick();
  }
  const verdict = verify(match.ndjson());
  assert.ok(verdict.ok && verdict.checked > 1, JSON.stringify(verdict));
  // the same log without its overrides is another tuning: it must not pass as this build's
  const [headerLine, ...rest] = match.ndjson().trim().split('\n');
  const { tune: _dropped, ...plainHeader } = JSON.parse(headerLine) as Record<string, unknown>;
  const stripped = verify([JSON.stringify(plainHeader), ...rest].join('\n'));
  assert.equal(stripped.ok, false);
});

test('a match without overrides has no tune field in its header', () => {
  assert.equal('tune' in Match.create(21, lineup(21, 3)).header, false);
});
