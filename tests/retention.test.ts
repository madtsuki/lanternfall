import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prune } from '../apps/server/retention';

test('log retention drops logs past their age, then the oldest until the rest fit', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-retain-'));
  const a = join(root, 'matches'),
    b = join(root, 'uploads');
  mkdirSync(a);
  mkdirSync(b);
  const now = Date.now(),
    day = 86_400_000;
  const put = (dir: string, name: string, kb: number, ageDays: number) => {
    const f = join(dir, name);
    writeFileSync(f, Buffer.alloc(kb * 1024));
    const t = (now - ageDays * day) / 1000;
    utimesSync(f, t, t);
  };
  put(a, 'ancient.ndjson', 1, 40);
  put(a, 'old.ndjson', 300, 5);
  put(b, 'mid.ndjson', 300, 3);
  put(a, 'new.ndjson', 300, 1);
  const r = prune([a, b], { maxBytes: 700 * 1024, maxAgeMs: 30 * day }, now);
  assert.equal(r.files, 2);
  assert.deepEqual([...readdirSync(a), ...readdirSync(b)].sort(), ['mid.ndjson', 'new.ndjson']);
  assert.equal(
    prune([a, b], { maxBytes: 700 * 1024, maxAgeMs: 30 * day }, now).files,
    0,
    'nothing more to do',
  );
});

test('log retention: a limit that is not a number above zero deletes nothing, and a missing folder is skipped', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-retain-'));
  const a = join(root, 'matches');
  mkdirSync(a);
  const now = Date.now(),
    day = 86_400_000;
  for (const [name, age] of [
    ['old.ndjson.gz', 400],
    ['new.ndjson.gz', 1],
  ] as const) {
    const f = join(a, name);
    writeFileSync(f, Buffer.alloc(2048));
    const t = (now - age * day) / 1000;
    utimesSync(f, t, t);
  }
  const dirs = [a, join(root, 'no-such-folder')];
  for (const bad of [NaN, 0, -1, Infinity]) {
    const r = prune(dirs, { maxBytes: bad, maxAgeMs: bad }, now);
    assert.equal(r.files, 0, `a limit of ${bad} deleted logs`);
    assert.equal(r.total, 4096);
  }
  // one bad limit does not switch the other off
  assert.equal(prune(dirs, { maxBytes: NaN, maxAgeMs: 30 * day }, now).files, 1);
  assert.deepEqual(readdirSync(a), ['new.ndjson.gz']);
  assert.deepEqual(prune(dirs, { maxBytes: 1024, maxAgeMs: NaN }, now), { files: 1, bytes: 2048, total: 0 });
  assert.deepEqual(prune([join(root, 'no-such-folder')], { maxBytes: 1, maxAgeMs: 1 }, now), {
    files: 0,
    bytes: 0,
    total: 0,
  });
});

test('log retention removes a link, never the file it points to', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-retain-'));
  const a = join(root, 'uploads'),
    outside = join(root, 'keep.txt');
  mkdirSync(a);
  writeFileSync(outside, 'keep');
  symlinkSync(outside, join(a, 'link.ndjson.gz'));
  prune([a], { maxBytes: 1, maxAgeMs: 1 }, Date.now() + 10_000);
  assert.deepEqual(readdirSync(root).sort(), ['keep.txt', 'uploads']);
});
