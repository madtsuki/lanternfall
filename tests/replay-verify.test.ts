// verify() must not pass a log it did not really check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runHeadless } from '../src/net/match';
import { verify } from '../src/net/replay';

const lines = runHeadless(11, 3).ndjson().trim().split('\n');
const end = JSON.parse(lines[lines.length - 1]) as { t: string; tick: number };

test('a clean log verifies', () => {
  assert.equal(end.t, 'end');
  const v = verify(lines.join('\n'));
  assert.ok(v.ok && v.checked > 1 && v.reason === undefined, JSON.stringify(v));
});

test('a hash after the tick the replay ends on fails', () => {
  const v = verify(
    [...lines.slice(0, -1), JSON.stringify({ t: 'hash', tick: end.tick + 600, h: 'deadbeefdeadbeef' })].join(
      '\n',
    ),
  );
  assert.deepEqual([v.ok, v.reason, v.mismatchAt], [false, 'trailing', end.tick + 600]);
});

test('an end line on another tick than the replayed win fails', () => {
  const v = verify([...lines.slice(0, -1), JSON.stringify({ ...end, tick: end.tick + 5 })].join('\n'));
  assert.deepEqual([v.ok, v.reason], [false, 'trailing']);
});

test('a wrong hash fails with reason hash', () => {
  const i = lines.findIndex((l) => l.startsWith('{"t":"hash"'));
  const bad = [...lines];
  bad[i] = JSON.stringify({ ...JSON.parse(lines[i]), h: '0000000000000000' });
  const v = verify(bad.join('\n'));
  assert.deepEqual([v.ok, v.reason, v.mismatchAt], [false, 'hash', 60]);
});

test('nothing to check is not ok', () => {
  assert.deepEqual([verify(lines[0]).ok, verify(lines[0]).reason], [false, 'unchecked']);
  assert.deepEqual([verify('').ok, verify('').reason], [false, 'header']);
  assert.equal(verify(lines.slice(1).join('\n')).reason, 'header');
  assert.equal(verify('not json').reason, 'header');
});

test('a log from another sim version or tuning is reported as such', () => {
  for (const patch of [{ sim: '0.0.1' }, { tuningHash: 'x' }]) {
    const text = [JSON.stringify({ ...JSON.parse(lines[0]), ...patch }), ...lines.slice(1)].join('\n');
    const v = verify(text);
    assert.deepEqual([v.ok, v.reason, v.checked], [false, 'version', 0]);
    assert.ok(v.recorded && v.build);
    assert.ok(verify(text, { anyVersion: true }).ok, 'same sim underneath, so it replays when asked to');
  }
});
