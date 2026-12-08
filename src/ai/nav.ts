// Navigation graph for walking bodies, built by running the real sim physics from every standable tile.
// Because edges come from simulation, a bot that replays an edge's input pattern lands where the graph says.
import { World, TILE, fp, fdiv, tileAt, wdx, WIDTH } from '../sim/world';
import { B, moveBody, walkerControl, dims, bounce } from '../sim/sim';

export interface Act {
  kind: 'walk' | 'jump' | 'drop';
  dir: -1 | 0 | 1;
  delay: number;
  hold: number;
  glide: boolean;
}
export interface Edge {
  to: number;
  act: Act;
  cost: number;
}
export interface NavNode {
  id: number;
  col: number;
  row: number;
  x: number;
  y: number;
  edges: Edge[];
}
export interface Nav {
  nodes: NavNode[];
  index: Map<number, number>;
  kind: NavKind;
  /** each node's mirror image (the maps are mirror-symmetric), or null */ mirror: Int32Array | null;
}
export type NavKind = 'glimmer' | 'carry' | 'gossamer';

const key = (c: number, r: number) => r * 1000 + c;
/** bots hold Jump through the rise (variable jump height cuts a released jump) and let go before the apex hang: the
 *  same fixed arc every jump, so the graph stays what it was */
const RISE = 20;

export function actMask(a: Act, k: number): number {
  if (a.kind === 'walk') return a.dir < 0 ? B.L : B.R;
  let m = 0;
  if (a.kind === 'jump') {
    if (k < RISE || a.glide) m |= B.JUMP;
  } else if (k === 0) m |= B.JUMP | B.D;
  if (a.dir && k >= a.delay && (a.hold < 0 || k < a.delay + a.hold)) m |= a.dir < 0 ? B.L : B.R;
  return m;
}

export function buildNav(w: World, kind: NavKind): Nav {
  const m = w.map;
  const nodes: NavNode[] = [];
  const index = new Map<number, number>();
  for (let r = 1; r < m.height; r++)
    for (let c = 0; c < m.width; c++) {
      const t = tileAt(m, c, r);
      if ((t === '#' || t === '=') && tileAt(m, c, r - 1) === '.' && tileAt(m, c, r - 2) === '.') {
        index.set(key(c, r), nodes.length);
        nodes.push({ id: nodes.length, col: c, row: r, x: c * TILE + TILE / 2, y: r * TILE, edges: [] });
      }
    }
  const mirror = new Int32Array(nodes.length);
  for (const n of nodes) mirror[n.id] = index.get(key(m.width - 1 - n.col, n.row)) ?? -1;
  const nav: Nav = { nodes, index, kind, mirror: mirror.every((x) => x >= 0) ? mirror : null };
  const acts: Act[] = [];
  for (const dir of [-1, 1] as const) acts.push({ kind: 'walk', dir, delay: 0, hold: -1, glide: false });
  const glides = kind === 'gossamer' ? [false, true] : [false];
  for (const glide of glides) {
    acts.push({ kind: 'jump', dir: 0, delay: 0, hold: -1, glide });
    for (const dir of [-1, 1] as const)
      for (const [delay, hold] of [
        [0, -1],
        [8, -1],
        [16, -1],
        [24, -1],
        [0, 8],
        [0, 16],
        [0, 24],
      ])
        acts.push({ kind: 'jump', dir, delay, hold, glide });
  }
  for (const dir of [-1, 0, 1] as const)
    for (const delay of dir ? [4, 14] : [0]) acts.push({ kind: 'drop', dir, delay, hold: -1, glide: false });

  for (const n of nodes) {
    const best = new Map<number, Edge>();
    for (const a of acts) {
      if (a.kind === 'drop' && tileAt(m, n.col, n.row) !== '=') continue;
      const r = simulate(w, nav, n, a);
      if (r && r.to !== n.id) {
        const prev = best.get(r.to);
        if (!prev || r.cost < prev.cost) best.set(r.to, { to: r.to, act: a, cost: r.cost });
      }
    }
    n.edges = [...best.values()];
  }
  return nav;
}

function simulate(w: World, nav: Nav, n: NavNode, a: Act): { to: number; cost: number } | null {
  return simulateFrom(w, nav, n.x, n.y, a);
}

/** where `a` taken from standing at (x, y) lands: lets a bot jump from where it is instead of walking back to a tile centre */
export function simulateFrom(
  w: World,
  nav: Nav,
  x: number,
  y: number,
  a: Act,
): { to: number; cost: number } | null {
  const [hw, h] = dims('glimmer');
  const n = { x };
  const p = {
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
  };
  let prev = 0;
  for (let k = 0; k < 360; k++) {
    const mk = actMask(a, k);
    walkerControl(w, p, mk, mk & ~prev, nav.kind === 'carry', nav.kind === 'gossamer');
    prev = mk;
    moveBody(w, p, hw, h);
    bounce(w, p, hw);
    if (a.kind === 'walk') {
      if (p.onGround && Math.abs(wdx(n.x, p.x)) >= TILE) return land(nav, p.x, p.y, k + 1);
    } else if (k >= 2 && p.onGround) return land(nav, p.x, p.y, k + 1);
  }
  return null;
}

function land(nav: Nav, x: number, y: number, cost: number) {
  const id = nodeNear(nav, x, y);
  return id < 0 ? null : { to: id, cost };
}

/** node under a standing body (same row, nearest column within 1 tile) */
export function nodeNear(nav: Nav, x: number, y: number, fromX = x): number {
  if (y % TILE !== 0) return -1;
  const row = y / TILE,
    col = fdiv(x, TILE);
  let best = -1,
    bd = Infinity,
    bf = Infinity;
  for (const dc of [0, -1, 1]) {
    const c = (((col + dc) % 48) + 48) % 48;
    const id = nav.index.get(key(c, row));
    if (id === undefined) continue;
    const d = Math.abs(wdx(x, nav.nodes[id].x)),
      df = Math.abs(wdx(fromX, nav.nodes[id].x));
    // ties (a point exactly between two tiles) go to the node nearer the asker, so neither side is favoured
    if (d < bd || (d === bd && df < bf)) {
      bd = d;
      bf = df;
      best = id;
    }
  }
  return best;
}

/** nearest node to an arbitrary point, preferring the surface the point stands on */
export function nodeFor(nav: Nav, x: number, y: number, fromX = x): number {
  const exact = nodeNear(nav, x, Math.round(y / TILE) * TILE, fromX);
  if (exact >= 0) return exact;
  let best = -1,
    bd = Infinity;
  for (const n of nav.nodes) {
    const dx = Math.abs(wdx(x, n.x)),
      dy = n.y - y;
    const d = dx + Math.abs(dy) * 2 + (dy < 0 ? fp(400) : 0); // prefer surfaces at or below the point
    if (d < bd) {
      bd = d;
      best = n.id;
    }
  }
  return best;
}

/** Dijkstra; returns first edge on the cheapest path and its total cost. */
export function route(
  nav: Nav,
  from: number,
  goal: number,
  left = false,
): { edge: Edge | null; cost: number } {
  if (from === goal) return { edge: null, cost: 0 };
  // Equal-cost paths are broken by node order, which runs left to right. A walker heading left plans in the mirror
  // image instead, so Dusk and Dawn pick mirror-image paths in mirror-image spots (the maps are mirror-symmetric).
  if (left && nav.mirror) {
    const mr = nav.mirror,
      r = route(nav, mr[from], mr[goal]);
    const e = r.edge && nav.nodes[from].edges.find((x) => x.to === mr[r.edge!.to]);
    if (e || !r.edge) return { edge: e ?? null, cost: r.cost };
  }
  const N = nav.nodes.length;
  const dist = new Float64Array(N).fill(Infinity);
  const first: (Edge | null)[] = new Array(N).fill(null);
  const done = new Uint8Array(N);
  dist[from] = 0;
  for (;;) {
    let u = -1,
      bd = Infinity;
    for (let i = 0; i < N; i++)
      if (!done[i] && dist[i] < bd) {
        bd = dist[i];
        u = i;
      }
    if (u < 0) return { edge: null, cost: Infinity };
    if (u === goal) return { edge: first[u], cost: dist[u] };
    done[u] = 1;
    for (const e of nav.nodes[u].edges) {
      const nd = dist[u] + e.cost + 6;
      if (nd < dist[e.to]) {
        dist[e.to] = nd;
        first[e.to] = u === from ? e : first[u];
      }
    }
  }
}

export interface Navs {
  glimmer: Nav;
  carry: Nav;
  gossamer: Nav;
}
const cache = new WeakMap<World, Navs>();
export function navsFor(w: World): Navs {
  let n = cache.get(w);
  if (!n) {
    n = { glimmer: buildNav(w, 'glimmer'), carry: buildNav(w, 'carry'), gossamer: buildNav(w, 'gossamer') };
    cache.set(w, n);
  }
  return n;
}
export const WRAP = WIDTH;
