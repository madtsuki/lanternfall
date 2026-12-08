// Headless rendering (AGENTS.md §5): tools/render.ts draws a recorded match with the real renderer in
// headless Chromium. Skipped where Playwright's Chromium is not installed (npx playwright install chromium);
// the CI browser job sets REQUIRE_BROWSER=1 so it cannot be skipped there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { PageRenderer } from '../tools/render';
import { replaySeek } from '../tools/replay-tools';
import { hashState } from '../src/sim/sim';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** a frame of the playfield compresses to a few hundred KB; a blank one to a few KB */
const SMALLEST_REAL_FRAME_BYTES = 100_000;

const chromiumInstalled = fs.existsSync(chromium.executablePath());
const skip =
  !chromiumInstalled && !process.env.REQUIRE_BROWSER ? 'Playwright Chromium is not installed' : false;

test('render: a golden replay draws to a 1920x1080 PNG of the exact tick, per viewer', { skip }, async () => {
  const text = fs.readFileSync(path.join(import.meta.dirname, 'golden', 'seed12-3v3.ndjson'), 'utf8');
  const renderer = await PageRenderer.open();
  try {
    const frame = await renderer.frame(text, 1500);
    assert.equal(frame.tick, 1500);
    assert.equal(
      frame.hash,
      hashState(replaySeek(text, 1500).s),
      'the browser drew the state Node replays to',
    );
    assert.deepEqual([...frame.png.subarray(0, 8)], PNG_SIGNATURE, 'not a PNG');
    // IHDR: width and height are the two big-endian 32-bit numbers after the 16-byte signature + chunk
    // header
    assert.deepEqual([frame.png.readUInt32BE(16), frame.png.readUInt32BE(20)], [1920, 1080]);
    assert.ok(
      frame.png.length > SMALLEST_REAL_FRAME_BYTES,
      `a ${frame.png.length}-byte frame is a blank one`,
    );

    // seeking back, and as slot 0's team
    const earlier = await renderer.frame(text, 900, 0);
    assert.equal(earlier.tick, 900);
    assert.ok(!earlier.png.equals(frame.png));
  } finally {
    await renderer.close();
  }
});
