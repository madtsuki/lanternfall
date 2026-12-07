import { describe, it } from 'node:test';
import assert from 'node:assert';
import { WEARABLES, seasonalHat, resolveHat, SEASONAL } from '../src/client/cosmetics';

const d = (m: number, day: number) => new Date(2026, m - 1, day);

describe('wearables', () => {
  it('ids are unique and every hat has a name and icon', () => {
    assert.equal(new Set(WEARABLES.map((w) => w.id)).size, WEARABLES.length);
    for (const w of WEARABLES) { assert.ok(w.name); assert.ok(w.icon); }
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
});
