// Saved client settings are merged over the defaults key by key and type by type (src/client/options.ts mergeSaved):
// what localStorage holds is never trusted as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSaved } from '../src/client/options';

const D = { vol: 0.5, mode: 'solo', on: false };

test('mergeSaved keeps valid saved values and drops the rest', () => {
  assert.deepEqual(mergeSaved(D, { vol: 0.9, mode: 'room', on: true }), { vol: 0.9, mode: 'room', on: true });
  assert.deepEqual(
    mergeSaved(D, { vol: '1', mode: 7, on: 'yes', extra: 1 }),
    D,
    'wrong types and unknown keys',
  );
  assert.deepEqual(mergeSaved(D, { vol: NaN }), D, 'not a finite number');
  assert.deepEqual(
    mergeSaved(
      D,
      { vol: 9, mode: 'nope' },
      { vol: (v) => v <= 1, mode: (v) => v === 'solo' || v === 'room' },
    ),
    D,
    'turned down by its check',
  );
  for (const junk of [null, 'x', 3, [1, 2], undefined]) assert.deepEqual(mergeSaved(D, junk), D);
  assert.notEqual(mergeSaved(D, {}), D, 'a copy, never the defaults themselves');
});
