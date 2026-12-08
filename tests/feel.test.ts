import test from 'node:test';
import assert from 'node:assert';
import { B, walkerControl, moveBody, dims } from '../src/sim/sim';
import { TILE, BRANCH, fp, makeWorld, MAPS } from '../src/sim/world';

const w = makeWorld();
const body = (x: number, y: number) => ({
  x,
  y,
  vx: 0,
  vy: 0,
  onGround: true,
  drop: 0,
  facing: 1 as 1 | -1,
  kb: 0,
  kvx: 0,
  cy: 0,
  jb: 0,
  vj: 0,
});

/** peak height (px) of a jump that holds Jump for `hold` ticks, in open air */
function peak(hold: number): number {
  const p = body(0, 0);
  p.onGround = true;
  let prev = 0,
    top = 0;
  for (let k = 0; k < 80; k++) {
    const m = k < hold ? B.JUMP : 0;
    walkerControl(w, p, m, m & ~prev, false, false);
    prev = m;
    p.onGround = false;
    p.y += p.vy;
    top = Math.min(top, p.y);
  }
  return -top / 256;
}

test('variable jump height: a tap hops, a hold leaps, and holding through the rise is the full bot arc', () => {
  const tap = peak(1),
    full = peak(60),
    bot = peak(20);
  assert.ok(tap < full * 0.45, `tap ${tap} should be well under full ${full}`);
  assert.ok(tap > 30, `a tap still clears about a tile (${tap})`);
  assert.ok(bot > full * 0.9 && bot <= full, `bot arc ${bot} close to full ${full}`);
});

test('corner correction: a head that clips a ceiling corner slides past it', () => {
  // find a solid tile with open air below and beside it, then jump up so the head just clips its edge
  const [hw, h] = dims('glimmer');
  let found = false;
  for (const id of Object.keys(MAPS)) {
    if (found) break;
    const w = makeWorld(id),
      m = w.map;
    for (let r = 2; r < m.height - 6 && !found; r++)
      for (let c = 2; c < m.width - 3 && !found; c++) {
        const at = (cc: number, rr: number) => m.tiles[rr]?.[cc];
        if (at(c, r) !== '#' || at(c + 1, r) !== '.') continue;
        let open = true;
        for (let rr = r + 1; rr <= r + 3; rr++)
          for (const cc of [c, c + 1]) if (at(cc, rr) !== '.') open = false;
        if (!open) continue;
        found = true;
        const b = {
          x: (c + 1) * TILE + hw - fp(4),
          y: (r + 3) * TILE,
          vx: 0,
          vy: -fp(10),
          onGround: false,
          drop: 0,
        };
        for (let k = 0; k < 12; k++) moveBody(w, b, hw, h);
        assert.ok(b.y - h < (r + 1) * TILE, 'passed the ceiling instead of bonking');
        assert.ok(b.x - hw >= (c + 1) * TILE, 'nudged clear of the block');
      }
  }
  assert.ok(found, 'test map has a usable corner');
});

test('a flyer that slides sideways under a branch cannot rise through it', () => {
  // Night Garden row 23 has a branch over cols 20-27: come in from col 18 with the head at every depth in that row
  const w = makeWorld('night_garden');
  for (const form of ['matriarch', 'lance'] as const)
    for (const depth of [1, 8, 15, 16, 20, 30, 39]) {
      const [hw, h] = dims(form);
      const b = {
        x: 18 * TILE + TILE / 2,
        y: 23 * TILE + fp(depth) + h,
        vx: 0,
        vy: 0,
        onGround: false,
        drop: 0,
      };
      for (let i = 0; i < 40; i++) {
        b.vx = fp(4.2);
        b.vy = 0;
        moveBody(w, b, hw, h, true);
      }
      for (let i = 0; i < 30; i++) {
        b.vx = 0;
        b.vy = fp(-6.8);
        moveBody(w, b, hw, h, true);
      }
      assert.equal(b.y - h, 23 * TILE + BRANCH, `${form} with its head ${depth} px into the row`);
    }
});
