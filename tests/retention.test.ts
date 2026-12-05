import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prune } from '../apps/server/retention';

test('log retention drops logs past their age, then the oldest until the rest fit', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-retain-'));
  const a = join(root, 'matches'), b = join(root, 'uploads');
  mkdirSync(a); mkdirSync(b);
  const now = Date.now(), day = 86_400_000;
  const put = (dir: string, name: string, kb: number, ageDays: number) => {
    const f = join(dir, name); writeFileSync(f, Buffer.alloc(kb * 1024)); const t = (now - ageDays * day) / 1000; utimesSync(f, t, t);
  };
  put(a, 'ancient.ndjson', 1, 40);
  put(a, 'old.ndjson', 300, 5);
  put(b, 'mid.ndjson', 300, 3);
  put(a, 'new.ndjson', 300, 1);
  const r = prune([a, b], { maxBytes: 700 * 1024, maxAgeMs: 30 * day }, now);
  assert.equal(r.files, 2);
  assert.deepEqual([...readdirSync(a), ...readdirSync(b)].sort(), ['mid.ndjson', 'new.ndjson']);
  assert.equal(prune([a, b], { maxBytes: 700 * 1024, maxAgeMs: 30 * day }, now).files, 0, 'nothing more to do');
});
