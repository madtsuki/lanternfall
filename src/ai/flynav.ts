// Flight paths for Matriarchs and Embers. Flyers can go almost anywhere, but stone blocks them from every side and
// branches block them from below (they bump their heads), so "fly straight at it" gets stuck under ledges.
// The map is a grid of tile cells; a cell is where a flyer's body centre is. For each goal cell we keep a distance
// field (reverse BFS), so any flyer can look up which neighbouring cell gets it there fastest.
import { World, TILE, tileAt } from '../sim/world';

const W = 48, H = 27;
type Field = Int16Array;
const fields = new WeakMap<World, Map<number, Field>>();
const solid = (w: World, c: number, r: number) => r < 0 || r >= H || tileAt(w.map, ((c % W) + W) % W, r) === '#';
const branch = (w: World, c: number, r: number) => r >= 0 && r < H && tileAt(w.map, ((c % W) + W) % W, r) === '=';

/** can a flyer move from cell a to the neighbouring cell b? (up into a branch is blocked; down through it is fine) */
function canMove(w: World, c: number, r: number, dc: number, dr: number): boolean {
  const nc = c + dc, nr = r + dr;
  if (solid(w, nc, nr)) return false;
  if (dr < 0 && branch(w, nc, nr)) return false;
  // diagonal: both orthogonal steps must be open too, so we never cut a corner
  if (dc && dr) return canMove(w, c, r, dc, 0) && canMove(w, c, r, 0, dr) && canMove(w, c + dc, r, 0, dr);
  return true;
}

const STEPS: [number, number, number][] = [[1, 0, 10], [-1, 0, 10], [0, 1, 10], [0, -1, 10], [1, 1, 14], [-1, 1, 14], [1, -1, 14], [-1, -1, 14]];

function field(w: World, goal: number): Field {
  let m = fields.get(w); if (!m) { m = new Map(); fields.set(w, m); }
  let f = m.get(goal); if (f) return f;
  f = new Int16Array(W * H).fill(32767);
  // Dijkstra on a small grid (bucketed by cost), run backwards from the goal
  f[goal] = 0;
  const open: number[] = [goal];
  while (open.length) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
    const u = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    const uc = u % W, ur = (u / W) | 0;
    for (const [dc, dr, cost] of STEPS) {
      // reverse edge: v -> u must be a legal move
      const vc = (((uc - dc) % W) + W) % W, vr = ur - dr;
      if (vr < 0 || vr >= H || solid(w, vc, vr)) continue;
      if (!canMove(w, vc, vr, dc, dr)) continue;
      const v = vr * W + vc, nd = f[u] + cost;
      if (nd < f[v]) { if (f[v] === 32767) open.push(v); f[v] = nd; }
    }
  }
  m.set(goal, f);
  return f;
}

export const cellOf = (x: number, y: number) => { const c = ((Math.floor(x / TILE) % W) + W) % W, r = Math.max(0, Math.min(H - 1, Math.floor(y / TILE))); return r * W + c; };

/**
 * Where to steer next: the centre of the cell a couple of steps along the shortest flight from (x, y) to (tx, ty).
 * Returns null when the target is in the same or a neighbouring cell (fly straight), or unreachable.
 * `y` is the flyer's body centre. Coordinates are fixed point.
 */
export function flyWaypoint(w: World, x: number, y: number, tx: number, ty: number): { x: number; y: number } | null {
  const goal = cellOf(tx, ty), from = cellOf(x, y);
  if (goal === from) return null;
  const f = field(w, goal);
  if (f[from] >= 32767) return null;
  if (f[from] <= 14) return null;
  // walk two steps down the field (smoother than one), never past the goal
  let cur = from;
  for (let k = 0; k < 2 && f[cur] > 0; k++) {
    const cc = cur % W, cr = (cur / W) | 0;
    let best = cur, bd = f[cur];
    for (const [dc, dr] of STEPS) {
      if (!canMove(w, cc, cr, dc, dr)) continue;
      const n = (cr + dr) * W + ((((cc + dc) % W) + W) % W);
      if (f[n] < bd) { bd = f[n]; best = n; }
    }
    if (best === cur) break;
    cur = best;
    // a step that goes up next to a ledge must clear it first: stop there so we don't drift back under
    if (k === 0 && ((best / W) | 0) < cr) break;
  }
  const c = cur % W, r = (cur / W) | 0;
  // aim the cell centre in x, relative to our own x so wrapping works; y at the cell centre
  const cx = c * TILE + TILE / 2;
  let dx = cx - (((x % (W * TILE)) + W * TILE) % (W * TILE));
  if (dx > (W * TILE) / 2) dx -= W * TILE; else if (dx < -(W * TILE) / 2) dx += W * TILE;
  return { x: x + dx, y: r * TILE + TILE / 2 };
}
