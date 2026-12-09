import { describe, it } from 'node:test';
import assert from 'node:assert';
import { WEARABLES, seasonalHat, resolveHat, SEASONAL, hatAnchor, hatName } from '../src/client/cosmetics';
import manifest from '../assets/manifest.json' with { type: 'json' };

const d = (m: number, day: number) => new Date(2026, m - 1, day);

describe('wearables', () => {
  it('ids are unique and every hat has a name and icon', () => {
    assert.equal(new Set(WEARABLES.map((w) => w.id)).size, WEARABLES.length);
    for (const w of WEARABLES) {
      assert.notEqual(hatName(w.id), `hat.${w.id}.name`, `${w.id} has a name in data/strings/en.json`);
      assert.ok(w.icon);
    }
  });
  it('Seasonal follows the calendar', () => {
    assert.equal(seasonalHat(d(12, 7)), 'santa');
    assert.equal(seasonalHat(d(12, 31)), 'party');
    assert.equal(seasonalHat(d(1, 3)), 'party');
    assert.equal(seasonalHat(d(2, 14)), 'heart'); // inside Lunar New Year's window, the shorter holiday wins
    assert.equal(seasonalHat(d(2, 1)), 'lantern');
    assert.equal(seasonalHat(d(3, 17)), 'shamrock');
    assert.equal(seasonalHat(d(4, 5)), 'bunny');
    assert.equal(seasonalHat(d(7, 4)), 'sparkler');
    assert.equal(seasonalHat(d(10, 31)), 'witch');
    assert.equal(seasonalHat(d(11, 5)), 'diya');
    assert.equal(seasonalHat(d(11, 25)), 'maple');
    assert.equal(seasonalHat(d(5, 20)), 'none'); // between holidays: no hat
  });
  it('resolves choices; an unknown id (an old save) wears nothing', () => {
    assert.equal(resolveHat(SEASONAL, d(12, 7)), 'santa');
    assert.equal(resolveHat('ghost'), 'ghost');
    assert.equal(resolveHat('tophat'), 'none');
  });
  it('every character pose has a hat spot on its head, above the body and inside the art', () => {
    const poses = (manifest.assets as { id: string; w?: number; h?: number }[]).filter(
      (a) => a.id.startsWith('characters.') && !a.id.includes('@'),
    ); // palette variants share the classic shapes
    assert.ok(poses.length >= 40);
    for (const a of poses) {
      const h = hatAnchor(a.id),
        big = a.id.includes('.matriarch_');
      assert.ok(h.x > 0 && h.x < a.w! && h.y > 0 && h.y < a.h!, `${a.id} inside the art`);
      // the head sits in the top part of the art: y 18-27 of 64 for fireflies, 31-41 of 96 for the Matriarch
      assert.ok(h.y < (big ? 45 : 26), `${a.id}: hat at y ${h.y.toFixed(1)} is down on the body`);
      assert.ok(h.k > 0.5 && h.k < 0.9, `${a.id}: hat sized to the head`);
    }
  });
});
