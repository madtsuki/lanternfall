// Flight paths for Matriarchs and Embers. Flyers can go almost anywhere, but stone blocks them from every side and
// branches block them from below (they bump their heads), so "fly straight at it" gets stuck under ledges.
// The map is a grid of tile cells; a cell is where a flyer's body centre is. For each goal cell we keep a distance
// field (reverse Dijkstra), so any flyer can look up which neighbouring cell gets it there fastest.
//
// Steering: the path is a chain of cell centres. A flyer's body is up to 34 px wide, so aiming two or three cells
// ahead cuts corners and catches on the lip of a wall (the old bug under Hollow Oak's trunk, where flyers bounced
// between the wall and the hollow forever). flyWaypoint therefore only looks as far along the path as the flyer's
// whole body can travel in a straight line without touching anything.
import { World, TILE, tileAt, isSolid } from '../sim/world';

type Field = Int16Array;
const fields = new WeakMap<World, Map<number, Field>>();
const dimsOf = (w: World) => ({ W: w.map.width, H: w.map.height, wy: !!w.map.wrapY });
const solid = (w: World, c: number, r: number) => {
  const { H, wy } = dimsOf(w);
  return (!wy && (r < 0 || r >= H)) || isSolid(tileAt(w.map, c, r));
};
const branch = (w: World, c: number, r: number) => {
  const { H, wy } = dimsOf(w);
  return (wy || (r >= 0 && r < H)) && tileAt(w.map, c, r) === '=';
};

/** can a flyer move from cell a to the neighbouring cell b? (up into a branch is blocked; down through it is fine) */
function canMove(w: World, c: number, r: number, dc: number, dr: number): boolean {
  const nc = c + dc,
    nr = r + dr;
  if (solid(w, nc, nr)) return false;
  if (dr < 0 && branch(w, nc, nr)) return false;
  // diagonal: both orthogonal steps must be open too, so we never cut a corner
  if (dc && dr) return canMove(w, c, r, dc, 0) && canMove(w, c, r, 0, dr) && canMove(w, c + dc, r, 0, dr);
  return true;
}

const STEPS: [number, number, number][] = [
  [1, 0, 10],
  [-1, 0, 10],
  [0, 1, 10],
  [0, -1, 10],
  [1, 1, 14],
  [-1, 1, 14],
  [1, -1, 14],
  [-1, -1, 14],
];
/** STEPS mirrored: a flyer heading left breaks ties between equally short cells the mirror way, so neither side is favoured */
const STEPS_L: [number, number, number][] = STEPS.map(([dc, dr, c]) => [-dc, dr, c]);
const mod = (a: number, n: number) => ((a % n) + n) % n;

function field(w: World, goal: number): Field {
  let m = fields.get(w);
  if (!m) {
    m = new Map();
    fields.set(w, m);
  }
  let f = m.get(goal);
  if (f) return f;
  const { W, H, wy } = dimsOf(w);
  f = new Int16Array(W * H).fill(32767);
  // Dijkstra on a small grid, run backwards from the goal
  f[goal] = 0;
  const open: number[] = [goal];
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
    const u = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    const uc = u % W,
      ur = (u / W) | 0;
    for (const [dc, dr, cost] of STEPS) {
      // reverse edge: v -> u must be a legal move
      const vc = mod(uc - dc, W);
      let vr = ur - dr;
      if (wy) vr = mod(vr, H);
      else if (vr < 0 || vr >= H) continue;
      if (solid(w, vc, vr)) continue;
      if (!canMove(w, vc, vr, dc, dr)) continue;
      const v = vr * W + vc,
        nd = f[u] + cost;
      if (nd < f[v]) {
        if (f[v] === 32767) open.push(v);
        f[v] = nd;
      }
    }
  }
  m.set(goal, f);
  return f;
}

export function cellOf(w: World, x: number, y: number) {
  const { W, H, wy } = dimsOf(w);
  const c = mod(Math.floor(x / TILE), W);
  const r = wy ? mod(Math.floor(y / TILE), H) : Math.max(0, Math.min(H - 1, Math.floor(y / TILE)));
  return r * W + c;
}

/** does a body (half width hw, half height hh, centred at x,y) overlap anything that would stop it moving by (dx, dy)? */
function boxClear(w: World, x: number, y: number, hw: number, hh: number, up: boolean): boolean {
  const c0 = Math.floor((x - hw) / TILE),
    c1 = Math.floor((x + hw - 1) / TILE);
  const r0 = Math.floor((y - hh) / TILE),
    r1 = Math.floor((y + hh - 1) / TILE);
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      if (solid(w, c, r)) return false;
      // a branch only stops a flyer rising into it from below: its head row is the top row of the box
      if (up && r === r0 && branch(w, c, r) && !branch(w, c, r + 1)) return false;
    }
  return true;
}

/** sweep the body from (x, y) to (tx, ty) in small steps */
function lineClear(w: World, x: number, y: number, tx: number, ty: number, hw: number, hh: number): boolean {
  const dx = tx - x,
    dy = ty - y;
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (TILE / 5)));
  for (let i = 1; i <= n; i++)
    if (!boxClear(w, x + Math.trunc((dx * i) / n), y + Math.trunc((dy * i) / n), hw, hh, dy < 0))
      return false;
  return true;
}

/**
 * Where to steer next: a cell centre along the shortest flight from (x, y) to (tx, ty), as far ahead as the body
 * (half width hw, half height hh) can fly straight. Returns null when the target is in the same or a neighbouring
 * cell and the way is clear (fly straight), or when it is unreachable.
 * `y` is the flyer's body centre. Coordinates are fixed point; the result is relative to (x, y), unwrapped, so
 * `result.x - x` is the way to go even across a screen edge.
 */
export function flyWaypoint(
  w: World,
  x: number,
  y: number,
  tx: number,
  ty: number,
  hw = 17 * 256,
  hh = 15 * 256,
  facing = 1,
): { x: number; y: number } | null {
  const { W, H, wy } = dimsOf(w);
  const PW = W * TILE,
    PH = H * TILE;
  const rel = (cx: number, cy: number) => {
    let dx = cx - mod(x, PW);
    if (dx > PW / 2) dx -= PW;
    else if (dx < -PW / 2) dx += PW;
    let dy = cy - (wy ? mod(y, PH) : y);
    if (wy) {
      if (dy > PH / 2) dy -= PH;
      else if (dy < -PH / 2) dy += PH;
    }
    return { x: x + dx, y: y + dy };
  };
  const t = rel(tx, ty),
    dx = t.x - x;
  // a point exactly on a cell edge counts on the flyer's side of it (floor alone would always pick the right-hand cell)
  // A branch is only a slab along the top of its tile, so a flyer pressed up under one has its centre in the branch's
  // row. The grid puts it in the cell below (a branch cell can't be entered from beneath), so plan from there; planning
  // from the branch cell itself said "straight up" and pinned it under the slab.
  const fx = dx < 0 && mod(x, PW) % TILE === 0 ? x - 1 : x,
    fr = Math.floor(y / TILE),
    fc = Math.floor(mod(fx, PW) / TILE);
  let under = (wy || fr + 1 < H) && !solid(w, fc, fr + 1);
  if (under) {
    under = false;
    for (let c = Math.floor((x - hw) / TILE); c <= Math.floor((x + hw - 1) / TILE); c++)
      if (branch(w, c, fr)) under = true;
  }
  const goal = cellOf(w, dx > 0 && mod(tx, PW) % TILE === 0 ? tx - 1 : tx, ty),
    from = cellOf(w, fx, under ? y + TILE : y);
  if (goal === from) return null;
  const f = field(w, goal);
  if (f[from] >= 32767) return null;
  const steps = t.x < x || (t.x === x && facing < 0) ? STEPS_L : STEPS;
  if (f[from] <= 14 && lineClear(w, x, y, t.x, t.y, hw, hh)) return null;
  // walk down the field; keep the furthest cell we can still reach in a straight line
  let cur = from,
    pick = -1;
  for (let k = 0; k < 6 && f[cur] > 0; k++) {
    const cc = cur % W,
      cr = (cur / W) | 0;
    let best = cur,
      bd = f[cur];
    for (const [dc, dr] of steps) {
      if (!canMove(w, cc, cr, dc, dr)) continue;
      const n = mod(cr + dr, H) * W + mod(cc + dc, W);
      if (f[n] < bd) {
        bd = f[n];
        best = n;
      }
    }
    if (best === cur) break;
    cur = best;
    const p = rel((cur % W) * TILE + TILE / 2, ((cur / W) | 0) * TILE + TILE / 2);
    if (pick >= 0 && !lineClear(w, x, y, p.x, p.y, hw, hh)) break;
    pick = cur;
  }
  if (pick < 0) return null;
  return rel((pick % W) * TILE + TILE / 2, ((pick / W) | 0) * TILE + TILE / 2);
}
