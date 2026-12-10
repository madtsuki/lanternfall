// Lanternfall deterministic simulation.
// Rules (AGENTS.md §3): integers only (1/256 px), no Math.random/Date/IO, stable iteration order,
// state is plain JSON. step() advances the state in place; clone with cloneState() to branch or roll back.
import {
  World,
  FP,
  WIDTH,
  TILE,
  FLOOR,
  BRANCH,
  fp,
  fdiv,
  tileAt,
  isSolid,
  stopsBolt,
  wdx,
  wdy,
  wrapX,
  wrapY,
  boxHit,
  boxHitY,
  strHash,
} from './world';

export const SIM_VERSION = '0.28.0';
export { B } from './bits';
import { B, AIM } from './bits';
export const TEAM = ['dusk', 'dawn'] as const;
export type Team = 0 | 1;
export type Form = 'matriarch' | 'glimmer' | 'gossamer' | 'lance' | 'flare';
export type Role = 'matriarch' | 'glimmer';
export type WinBy = 'snuff' | 'harvest' | 'procession' | 'constellation' | 'daybreak' | '';

export interface Player {
  slot: number;
  team: Team;
  role: Role;
  form: Form;
  idx: number;
  /** Gossamer speed upgrade; stacks with a weapon (Lance/Flare) until the player is taken out */
  swift: boolean;
  /** ticks spent pushing a seed into the hearth; held in place and hittable meanwhile */
  dep: number;
  /** ticks left on this firefly's ping to its Matriarch (0 = not pinging) */
  ping: number;
  /** ticks spent standing still beside a kiln (0 = not at one): starts an upgrade at our own, calls the Matriarch at another */
  kw: number;
  /** ticks in a row spent still (no Left/Right, barely moving; walkers on the ground): an Ember deposits and enters a
   *  kiln only after hovering still, since it flies past both with a seed in hand */
  calm: number;
  /** ticks left after hopping off the beetle before we can board it (or tug its rider) again */
  off: number;
  /** walkers: coyote time (ticks a jump still works after walking off a ledge) and jump buffer (a Jump pressed this
   *  many ticks before landing still jumps on landing). Forgiveness for human timing; bots plan with the same rules. */
  cy: number;
  jb: number;
  /** walkers: 1 while rising from a jump (not a mushroom bounce); letting go of Jump then cuts the rise short */
  vj: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  onGround: boolean;
  drop: number;
  alive: boolean;
  respawn: number;
  carrying: boolean;
  riding: boolean;
  tug: boolean;
  kiln: number;
  kilnT: number;
  kb: number;
  kvx: number;
  dive: number;
  dvx: number;
  dvy: number;
  diveCd: number;
  strike: number;
  cd: number;
  recharge: number;
  prev: number;
  shield: number;
  /** Matriarch: 1 once the current dive has connected; a dive that ends at 0 is a whiff */
  diveHit: number;
  /** Ember: the 8-way direction of the last thrust or shot (-1, 0 or 1 each); a thrust keeps it until it ends */
  aimX: number;
  aimY: number;
}
export interface State {
  v: 1;
  tick: number;
  /** xorshift32 state; rolls back with the rest of State */ rng: number;
  players: Player[];
  wicks: [number, number];
  hearth: [number, number];
  pods: { x: number; y: number; seeds: number; t: number }[];
  /** dropped seeds. `roll`: ticks left rolling toward the centre (a seed knocked out of its own hearth's mouth), and
   *  `ledge`: the height it first landed at (-1 before), so it stops once it has rolled off that ledge */
  loose: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    onGround: boolean;
    drop: number;
    roll: number;
    ledge: number;
  }[];
  kilns: { x: number; y: number; type: 'lance' | 'flare' | 'gossamer'; owner: number }[];
  stones: { x: number; y: number; owner: number; prog: number; progTeam: number }[];
  beetle: { x: number; rider: number; tugBy: number; tugT: number; steps: number };
  bolts: { x: number; y: number; vx: number; vy: number; team: Team; owner: number; ttl: number }[];
  cTeam: number;
  cT: number;
  winner: number;
  winBy: WinBy;
  endTick: number;
}
export interface Ev {
  e: string;
  tick: number;
  [k: string]: unknown;
}
export interface SlotCfg {
  team: Team;
  role: Role;
}

// Body sizes in fp: [half width, height]
const DIMS: Record<Form, [number, number]> = {
  glimmer: [fp(11), fp(22)],
  gossamer: [fp(11), fp(22)],
  lance: [fp(13), fp(26)],
  flare: [fp(13), fp(26)],
  matriarch: [fp(17), fp(30)],
};
export const dims = (f: Form) => DIMS[f];
export const isWalker = (f: Form) => f === 'glimmer' || f === 'gossamer';
/** how long a carrier stands at the hearth to deposit: Embers take longer, since they can fly straight in and also fight */
export const depositTicksOf = (w: World, f: Form) =>
  isWalker(f) ? w.tun.depositTicks : w.tun.emberDepositTicks;
const SADDLE = fp(80);
/** how far a head that clips a ceiling corner gets nudged sideways to slip past it */
const CORNER = fp(8);
const MATRIARCH_EDGE = fp(28);
const Z = {
  hearth: [fp(110), fp(190)],
  kiln: [fp(30), fp(100)],
  stone: [fp(28), fp(90)],
  pod: [fp(26), fp(60)],
  beetle: [fp(80), fp(90)],
  seed: [fp(8), fp(16)],
  bolt: [fp(8), fp(10)],
} as const;

export function cloneState(s: State): State {
  return structuredClone(s);
}
export function hashState(s: State): string {
  return strHash(JSON.stringify(s));
}

export function createState(w: World, slots: SlotCfg[], seed = 1): State {
  const m = w.map;
  const count = [0, 0];
  const players: Player[] = slots.map((c, slot) => {
    const idx = c.role === 'glimmer' ? count[c.team]++ : -1;
    const p: Player = {
      slot,
      team: c.team,
      role: c.role,
      form: c.role === 'matriarch' ? 'matriarch' : 'glimmer',
      idx,
      swift: false,
      dep: 0,
      ping: 0,
      kw: 0,
      calm: 0,
      off: 0,
      cy: 0,
      jb: 0,
      vj: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      facing: c.team === 0 ? 1 : -1,
      onGround: false,
      drop: 0,
      alive: true,
      respawn: 0,
      carrying: false,
      riding: false,
      tug: false,
      kiln: -1,
      kilnT: 0,
      kb: 0,
      kvx: 0,
      dive: 0,
      dvx: 0,
      dvy: 0,
      diveCd: 0,
      strike: 0,
      cd: 0,
      recharge: 0,
      prev: 0,
      shield: 0,
      diveHit: 0,
      aimX: c.team === 0 ? 1 : -1,
      aimY: 0,
    };
    placeAtSpawn(w, p);
    return p;
  });
  const o = (t: string) => m.objects.filter((x) => x.type === t);
  const beetle = o('beetle')[0];
  return {
    v: 1,
    tick: 0,
    rng: (Math.imul(seed | 0, 0x9e3779b1) ^ 0x2545f491) >>> 0 || 1,
    players,
    wicks: [wicksFor(w, players, 0), wicksFor(w, players, 1)],
    hearth: [0, 0],
    pods: o('seedpod').map((p) => ({ x: fp(p.x), y: fp(p.y), seeds: w.tun.podStart, t: 0 })),
    loose: [],
    kilns: o('kiln').map((k) => ({ x: fp(k.x), y: fp(k.y), type: k.kiln!, owner: -1 })),
    stones: o('moonstone').map((k) => ({ x: fp(k.x), y: fp(k.y), owner: -1, prog: 0, progTeam: -1 })),
    beetle: { x: fp(beetle.x), rider: -1, tugBy: -1, tugT: 0, steps: 0 },
    bolts: [],
    cTeam: -1,
    cT: 0,
    winner: -1,
    winBy: '',
    endTick: 0,
  };
}

/**
 * Seeds to fill a hearth: more Glimmers carry more seeds, so a bigger team has a bigger hearth (at a flat 28, harvest
 * ended half of all 4v4 and 5v5 bot matches and a tenth of 2v2 ones).
 */
export function socketsFor(w: World, players: { team: Team; role: Role }[], team: number): number {
  const g = players.filter((p) => p.team === team && p.role === 'glimmer').length;
  return Math.round(w.tun.socketsBase + w.tun.socketsPer * g);
}

/**
 * How long a team must hold all three moonstones: `holdAllTicks` at 3v3 (two Glimmers each), `holdLessPerGlimmer` less
 * for each extra Glimmer, more for each one fewer. A crowd contests stones far more, so a fixed 18 s let constellation
 * end a third of 2v2 bot matches and a seventh of 5v5 ones.
 */
export function holdFor(w: World, players: { team: Team; role: Role }[], team: number): number {
  const g = players.filter((p) => p.team === team && p.role === 'glimmer').length;
  return Math.max(60, w.tun.stoneHold - w.tun.stoneHoldLess * (g - 2));
}

/**
 * How often a pod grows a seed: `regrowTicks` up to 4v4, `regrowLessPerGlimmer` sooner for each Glimmer a team has
 * beyond three (so at 5v5). The pods are the same at every team size, so at 5v5 eight Glimmers shared the seeds six
 * shared at 4v4, and harvest ended only an eighth of 5v5 bot matches whatever the hearth size. (Starting at 4v4
 * pushed 4v4 harvest from a quarter of matches to over a third.)
 */
export function regrowFor(w: World, players: { role: Role }[]): number {
  const g = players.filter((p) => p.role === 'glimmer').length >> 1;
  return Math.max(300, w.tun.podRegrow - w.tun.podRegrowLess * Math.max(0, g - 3));
}

/** which team's half `x` is on (0 Dusk, 1 Dawn), or -1 for the centre column */
export function podSide(w: World, x: number): number {
  const mid = WIDTH / 2;
  if (x === mid) return -1;
  return x < mid === w.hearths[0].x < mid ? 0 : 1;
}

/** a Matriarch's wicks: bigger teams field more Embers to hunt her, so she gets more (4 up to 3v3, 5 at 4v4, 6 at 5v5) */
export function wicksFor(w: World, players: { team: Team }[], team: number): number {
  const n = players.filter((p) => p.team === team).length;
  return n >= w.tun.bigTeam ? w.tun.bigWicks : n >= w.tun.midTeam ? w.tun.midWicks : w.tun.wicks;
}

function placeAtSpawn(w: World, p: Player) {
  const sp = w.map.spawns[TEAM[p.team]];
  const [x, y] = p.role === 'matriarch' ? sp.matriarch : sp.glimmers[p.idx % sp.glimmers.length];
  p.x = fp(x);
  p.y = fp(y);
  p.vx = 0;
  p.vy = 0;
  p.onGround = false;
}

// ------------------------------------------------------------------ movement
export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  drop: number;
}

/** `ceil`: branches are solid from below too (flyers bump their heads; walkers jump up through them) */
export function moveBody(w: World, b: Body, hw: number, h: number, ceil = false) {
  const m = w.map;
  b.x += b.vx;
  const r0 = fdiv(b.y - h, TILE),
    r1 = fdiv(b.y - 1, TILE);
  if (b.vx > 0) {
    const c = fdiv(b.x + hw - 1, TILE);
    for (let r = r0; r <= r1; r++)
      if (isSolid(tileAt(m, c, r))) {
        b.x = c * TILE - hw;
        b.vx = 0;
        break;
      }
  } else if (b.vx < 0) {
    const c = fdiv(b.x - hw, TILE);
    for (let r = r0; r <= r1; r++)
      if (isSolid(tileAt(m, c, r))) {
        b.x = (c + 1) * TILE + hw;
        b.vx = 0;
        break;
      }
  }
  b.x = wrapX(b.x);
  const oldY = b.y;
  b.y += b.vy;
  b.onGround = false;
  const c0 = fdiv(b.x - hw, TILE),
    c1 = fdiv(b.x + hw - 1, TILE);
  if (b.vy >= 0) {
    for (let r = Math.ceil(oldY / TILE); r <= fdiv(b.y, TILE); r++) {
      let hit = false;
      for (let c = c0; c <= c1; c++) {
        const t = tileAt(m, c, r);
        if (isSolid(t) || (t === '=' && b.drop <= 0)) {
          hit = true;
          break;
        }
      }
      if (hit) {
        b.y = r * TILE;
        b.vy = 0;
        b.onGround = true;
        break;
      }
    }
  } else {
    const nh = b.y - h,
      oh = oldY - h;
    const nr = fdiv(nh, TILE),
      or = fdiv(oh, TILE);
    // a branch stops a rising flyer where its head crosses the slab's underside (BRANCH below the tile top), not where
    // it enters the tile row: a flyer that slid in sideways under a branch, head already inside that row, used to rise
    // straight through it. sr is the head's row; a head that slid sideways into the slab itself is pushed back under it.
    const sr = fdiv(oh, TILE),
      slab = ceil && nh < sr * TILE + BRANCH;
    if (nr < or || slab) {
      const blocks = (c: number) =>
        (nr < or && isSolid(tileAt(m, c, nr))) || (slab && tileAt(m, c, sr) === '=');
      let hitL = false,
        hitR = false,
        any = false;
      for (let c = c0; c <= c1; c++)
        if (blocks(c)) {
          any = true;
          if (c === c0) hitL = true;
          if (c === c1) hitR = true;
        }
      // corner correction: a head that clips the very edge of a block slides past it instead of stopping dead
      const free = (x: number) => {
        for (let c = fdiv(x - hw, TILE); c <= fdiv(x + hw - 1, TILE); c++) {
          if (blocks(c)) return false;
          for (let r = nr + 1; r <= fdiv(b.y - 1, TILE); r++) if (isSolid(tileAt(m, c, r))) return false;
        }
        return true;
      };
      if (any && c0 !== c1 && hitL !== hitR) {
        const push = hitL ? (c0 + 1) * TILE - (b.x - hw) : -(b.x + hw - c1 * TILE);
        if (Math.abs(push) <= CORNER && free(b.x + push)) {
          b.x = wrapX(b.x + push);
          any = false;
        }
      }
      if (any) {
        // stop under whichever surface the head met first (the lower one)
        let stop = nh;
        for (let c = c0; c <= c1; c++) {
          if (nr < or && isSolid(tileAt(m, c, nr))) stop = Math.max(stop, (nr + 1) * TILE);
          if (slab && tileAt(m, c, sr) === '=') stop = Math.max(stop, sr * TILE + BRANCH);
        }
        b.y = stop + h;
        b.vy = 0;
      }
    }
    if (!m.wrapY && b.y - h < 0) {
      b.y = h;
      b.vy = 0;
    }
  }
  if (m.wrapY) b.y = wrapY(b.y);
}

/**
 * Mushroom caps ('^') throw whatever lands on them back up. Called after moveBody for players (and by the bot
 * nav builder, so bots plan with it). Returns true if it bounced.
 */
export function bounce(w: World, b: Body, hw: number): boolean {
  if (!b.onGround) return false;
  const r = fdiv(b.y, TILE);
  for (let c = fdiv(b.x - hw, TILE); c <= fdiv(b.x + hw - 1, TILE); c++) {
    if (tileAt(w.map, c, r) === '^') {
      b.vy = w.tun.bounce;
      b.onGround = false;
      b.drop = 0;
      return true;
    }
  }
  return false;
}

export function onPlatform(w: World, b: Body, hw: number): boolean {
  if (!b.onGround) return false;
  const r = fdiv(b.y, TILE);
  for (let c = fdiv(b.x - hw, TILE); c <= fdiv(b.x + hw - 1, TILE); c++)
    if (isSolid(tileAt(w.map, c, r))) return false;
  return true;
}

const dirOf = (m: number) => (m & B.R ? 1 : 0) - (m & B.L ? 1 : 0);
/**
 * 8-way aim (Matriarch dive, Ember thrust and shot): the aim bits when any are held (phone drag-to-aim, gamepad right
 * stick), so you can attack one way while moving another; else the held directions; with none, the way she faces.
 */
export function aimOf(m: number, facing: 1 | -1): [number, number] {
  if (m & AIM) {
    const ax = (m & B.AR ? 1 : 0) - (m & B.AL ? 1 : 0),
      ay = (m & B.AD ? 1 : 0) - (m & B.AU ? 1 : 0);
    if (ax || ay) return [ax, ay];
  }
  const dy = m & B.D ? 1 : m & B.U ? -1 : 0;
  return [dirOf(m) || (dy ? 0 : facing), dy];
}

/**
 * Glimmer / Gossamer controls. Shared with the bot nav builder so bots plan with the real physics. Returns true on the
 * tick it jumps. Forgiveness (Celeste-style): a jump still works for `coyote` ticks after walking off a ledge (falling
 * only, so it never eats a mushroom bounce), a Jump pressed up to `jumpBuffer` ticks before landing jumps on landing,
 * holding Jump through the top of the arc halves gravity there (apex hang), so landing on a ledge three rows up
 * has room for human timing, and letting go early cuts the jump short (variable height). Bots hold Jump through the
 * rise (nav.ts actMask), which gives exactly the old fixed-height arc.
 */
export function walkerControl(
  w: World,
  p: Player | (Body & { facing: 1 | -1; kb: number; kvx: number; cy: number; jb: number; vj: number }),
  m: number,
  pressed: number,
  carrying: boolean,
  gossamer: boolean,
): boolean {
  const t = w.tun;
  const dir = dirOf(m);
  if (p.kb > 0) {
    p.kb--;
    p.vx = p.kvx;
  } else {
    p.vx = dir * (gossamer ? t.sRun : carrying ? t.gRunCarry : t.gRun);
    if (dir) p.facing = dir as 1 | -1;
  }
  if (p.drop > 0) p.drop--;
  if (p.onGround) p.cy = t.coyote;
  else if (p.cy > 0) p.cy--;
  if (pressed & B.JUMP) p.jb = t.jumpBuffer;
  else if (p.jb > 0) p.jb--;
  let jumped = false;
  if (p.jb > 0 && (p.onGround || (p.cy > 0 && p.vy >= 0))) {
    p.jb = 0;
    if (m & B.D && p.onGround && onPlatform(w, p, DIMS.glimmer[0])) p.drop = 10;
    else {
      p.vy = t.gJump;
      p.cy = 0;
      p.onGround = false;
      p.vj = 1;
      jumped = true;
    }
  }
  // variable jump height: letting go of Jump while still rising fast cuts the rise, so a tap is a hop and a hold is a leap
  if (p.vj && (p.onGround || p.vy >= 0)) p.vj = 0;
  if (p.vj && !(m & B.JUMP) && p.vy < -t.jumpCut) {
    p.vy = -t.jumpCut;
    p.vj = 0;
  }
  p.vy += m & B.JUMP && !p.onGround && p.vy > -t.apexVel && p.vy < t.apexVel ? t.apexGrav : t.gGrav;
  const cap = gossamer && m & B.JUMP && p.vy > 0 ? t.sGlide : t.gMaxFall;
  if (p.vy > cap) p.vy = cap;
  return jumped;
}

/**
 * Matriarch / Ember flight. Holding Jump or Up climbs (it flaps again each time the climb runs out; tapping Jump still
 * climbs faster), letting go floats down slowly, and Down drops at full speed. Flying on the stick leaves a phone's
 * right thumb free to aim.
 */
function flyerControl(
  w: World,
  p: Player,
  m: number,
  pressed: number,
  run: number,
  flap: number,
  grav: number,
  maxFall: number,
  float: number,
  brake: number,
  ev: Ev[],
  tick: number,
) {
  const dir = dirOf(m);
  if (p.kb > 0) {
    p.kb--;
    p.vx = p.kvx;
  } else {
    p.vx = dir * run;
    if (dir) p.facing = dir as 1 | -1;
  }
  if (p.drop > 0) p.drop--;
  // flyers sink through branches while holding Down (walkers still need Down + jump)
  if (m & B.D) p.drop = Math.max(p.drop, 2);
  if (pressed & B.JUMP) {
    if (m & B.D && onPlatform(w, p, DIMS[p.form][0])) p.drop = 10;
    else {
      p.vy = flap;
      ev.push({ e: 'flap', tick, slot: p.slot, noisy: true });
    }
  } else if (m & (B.JUMP | B.U) && !(m & B.D) && p.vy >= 0) {
    p.vy = flap;
    ev.push({ e: 'flap', tick, slot: p.slot, noisy: true });
  }
  p.vy += grav;
  const cap = m & B.D ? maxFall : float;
  if (p.vy > cap) p.vy = Math.max(cap, p.vy - grav * brake); // brakes into the float in a few ticks instead of stopping dead
}

/**
 * A Lance thrust's hit box (centre x, bottom y, half width, height): it reaches lReach past the body in its 8-way aim
 * direction, and a diagonal one fills the corner square. Shared with bots and the debug overlay.
 */
export function lanceBoxOf(
  w: World,
  form: Form,
  x: number,
  y: number,
  aimX: number,
  aimY: number,
): [number, number, number, number] {
  const [hw, h] = DIMS[form];
  const R = w.tun.lReach,
    half = R >> 1;
  const bx = aimX ? wrapX(x + aimX * (hw + half)) : x,
    bw = aimX ? half : hw;
  const by = aimY < 0 ? y - h : aimY > 0 ? y + R : y - fp(2),
    bh = aimY ? R : h - fp(4);
  return [bx, by, bw, bh];
}

/** where a Flare bolt starts and how fast it moves (x, y, vx, vy). Shared with bots so they aim like the sim fires. */
export function boltLaunch(
  w: World,
  px: number,
  py: number,
  ax: number,
  ay: number,
): [number, number, number, number] {
  const [hw, h] = DIMS.flare,
    t = w.tun;
  const sp = ax && ay ? t.fSpeedDiag : t.fSpeed;
  let y = py - (h >> 1) + ay * (h >> 1);
  if (w.map.wrapY) y = wrapY(y);
  return [wrapX(px + ax * hw), y, ax * sp, ay * sp];
}

/** true when a bolt fired this way flies `ticks` ticks without hitting stone or a branch */
export function boltClear(w: World, px: number, py: number, ax: number, ay: number, ticks: number): boolean {
  let [x, y, vx, vy] = boltLaunch(w, px, py, ax, ay);
  for (let i = 0; i < ticks; i++) {
    x = wrapX(x + vx);
    y += vy;
    if (w.map.wrapY) y = wrapY(y);
    if (stopsBolt(w.map, x, y)) return false;
  }
  return true;
}

// ------------------------------------------------------------------ step
export function step(s: State, inputs: ArrayLike<number>, w: World): Ev[] {
  const ev: Ev[] = [];
  if (s.winner >= 0) return ev;
  const t = w.tun;
  const hit = w.map.wrapY ? boxHitY : boxHit;
  const tick = ++s.tick;
  const moonset = tick >= t.moonsetStart;
  if (tick === t.moonsetStart) ev.push({ e: 'moonset', tick });
  const win = (team: number, by: WinBy, extra?: Record<string, unknown>) => {
    if (s.winner >= 0) return;
    s.winner = team;
    s.winBy = by;
    s.endTick = tick;
    ev.push({ e: 'win', tick, team: TEAM[team], by, ...extra });
  };

  // Fair tie-breaks: a seeded coin flip each tick picks the processing order, so no slot or team always moves,
  // claims or strikes first. (Tick parity is not enough: symmetric spawns make contested arrivals land on the same tick.)
  let x = s.rng;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  s.rng = x >>> 0;
  const order = s.rng & 0x100 ? s.players.slice().reverse() : s.players;

  // 1. controls + movement
  for (const p of order) {
    const m = inputs[p.slot] | 0;
    const pressed = m & ~p.prev;
    p.prev = m;
    if (pressed & B.REPORT) ev.push({ e: 'report', tick, slot: p.slot });
    if (pressed & B.PING && p.alive && p.form !== 'matriarch') ping(s, w, p, ev);
    if (!p.alive) {
      if (p.respawn > 0 && --p.respawn === 0) {
        placeAtSpawn(w, p);
        p.alive = true;
        p.shield = w.tun.shield;
        ev.push({ e: 'spawn', tick, slot: p.slot });
      }
      continue;
    }
    if (p.shield > 0) p.shield--;
    if (p.kiln >= 0) {
      if (--p.kilnT <= 0) {
        // upgrades layer: the Gossamer kiln adds speed (a walker becomes a Gossamer, an Ember keeps its weapon),
        // a weapon kiln sets the weapon and keeps any speed already earned
        const k = s.kilns[p.kiln];
        p.kiln = -1;
        p.vy = 0;
        if (k.type === 'gossamer') {
          p.swift = true;
          if (isWalker(p.form)) p.form = 'gossamer';
        } else p.form = k.type;
        ev.push({ e: 'transform', tick, slot: p.slot, form: p.form, swift: p.swift });
      }
      continue;
    }
    if (p.riding) {
      if (pressed & (B.ACT | B.JUMP) && s.beetle.tugBy < 0) {
        p.riding = false;
        s.beetle.rider = -1;
        p.vy = t.gJump;
        p.y -= fp(4);
        p.off = t.beetleRemount;
        ev.push({ e: 'dismount', tick, slot: p.slot });
      }
      continue;
    }
    if (p.tug) continue;
    if (p.dep > 0) {
      p.vx = 0;
      p.vy = 0;
      continue;
    }
    if (p.form === 'matriarch') {
      if (p.dive > 0) {
        p.dive--;
        p.vx = p.dvx;
        p.vy = p.dvy;
        if (p.dvy > 0) p.drop = Math.max(p.drop, 2); // a downward dive punches through branches
        if (p.dive === 0) {
          p.diveCd = t.mDiveCd;
          if (p.vy < 0) p.vy = 0;
          if (!p.diveHit) ev.push({ e: 'whiff', tick, slot: p.slot });
        }
      } else {
        if (p.diveCd > 0) p.diveCd--;
        if (pressed & B.ACT && p.diveCd === 0) {
          // 8-way dive: held directions aim it; with none held it goes the way she faces
          const [dx, dy] = aimOf(m, p.facing);
          if (dx) p.facing = dx as 1 | -1;
          const sp = dx && dy ? t.mDiveDiag : t.mDive;
          p.dvx = dx * sp;
          p.dvy = dy * sp;
          p.dive = t.mDiveTicks;
          p.diveHit = 0;
          p.vx = p.dvx;
          p.vy = p.dvy;
          ev.push({ e: 'dive', tick, slot: p.slot });
        } else
          flyerControl(w, p, m, pressed, t.mRun, t.mFlap, t.mGrav, t.mMaxFall, t.mFloat, t.mBrake, ev, tick);
      }
    } else if (p.form === 'lance' || p.form === 'flare') {
      // an Ember carrying a seed flies slower (less so when swift) but still fights
      const run = p.carrying ? (p.swift ? t.eRunSwiftCarry : t.eRunCarry) : p.swift ? t.eRunSwift : t.eRun;
      flyerControl(w, p, m, pressed, run, t.eFlap, t.eGrav, t.eMaxFall, t.eFloat, t.eBrake, ev, tick);
      if (p.strike > 0) p.strike--;
      if (p.cd > 0) p.cd--;
      if (p.recharge > 0) p.recharge--;
      // both Embers attack in 8 directions, aimed like the Matriarch's dive
      if (pressed & B.ACT && (p.form === 'lance' ? p.cd === 0 : p.recharge === 0)) {
        const [ax, ay] = aimOf(m, p.facing);
        p.aimX = ax;
        p.aimY = ay;
        if (ax) p.facing = ax as 1 | -1;
        if (p.form === 'lance') {
          p.strike = t.strikeTicks;
          p.cd = t.lCd + t.strikeTicks;
          ev.push({ e: 'strike', tick, slot: p.slot, ax, ay });
        } else {
          const [x, y, vx, vy] = boltLaunch(w, p.x, p.y, ax, ay);
          s.bolts.push({ x, y, vx, vy, team: p.team, owner: p.slot, ttl: t.fTtl });
          p.recharge = t.fRecharge;
          ev.push({ e: 'shot', tick, slot: p.slot, ax, ay });
        }
      }
    } else {
      if (walkerControl(w, p, m, pressed, p.carrying, p.form === 'gossamer'))
        ev.push({ e: 'jump', tick, slot: p.slot, noisy: true });
    }
    const [hw, h] = DIMS[p.form];
    moveBody(w, p, hw, h, !isWalker(p.form));
    // holding Down keeps you on a mushroom cap instead of being thrown, so you can walk across one (to the beetle, say);
    // and the beetle covers any cap it stands on, so going to board it never throws you over it
    const underBeetle =
      p.form !== 'matriarch' && hit(p.x, p.y, hw, h, s.beetle.x, FLOOR, Z.beetle[0], Z.beetle[1]);
    if (!(m & B.D) && !underBeetle && bounce(w, p, hw))
      ev.push({ e: 'bounce', tick, slot: p.slot, noisy: true });
  }

  // 2. beetle: tug resolution, movement, riders
  const bt = s.beetle;
  const kills = new Map<number, { by: number; cause: string }>();
  if (bt.tugBy >= 0) {
    if (--bt.tugT <= 0) {
      const ch = s.players[bt.tugBy];
      ch.tug = false;
      bt.tugBy = -1;
      if (bt.rider >= 0) {
        die(s, w, s.players[bt.rider], ch.slot, 'tug', ev, win);
      }
      mount(s, ch, ev);
    }
  } else if (bt.rider >= 0) {
    const r = s.players[bt.rider];
    bt.x += (r.team === 0 ? -1 : 1) * (moonset ? t.beetleFast : t.beetle);
    bt.steps++;
    if (bt.x <= w.gateX[0]) win(0, 'procession');
    if (bt.x >= w.gateX[1]) win(1, 'procession');
  }
  if (bt.rider >= 0) {
    const r = s.players[bt.rider];
    r.x = bt.x;
    r.y = FLOOR - SADDLE;
    r.vx = 0;
    r.vy = 0;
    r.facing = r.team === 0 ? -1 : 1;
  }

  // 2b. pings: each lasts until the Matriarch gets there, the caller is taken out, or it runs out
  for (const c of s.players) {
    if (c.ping <= 0) continue;
    const q = s.players.find((x) => x.team === c.team && x.form === 'matriarch');
    let end = '';
    if (!c.alive) end = 'caller_down';
    else if (
      q &&
      q.alive &&
      Math.abs(wdx(q.x, c.x)) < t.pingAnswer &&
      Math.abs(wdy(w.map, c.y, q.y)) < t.pingAnswer
    )
      end = 'answered';
    else if (--c.ping <= 0) end = 'expired';
    if (end) {
      ev.push({ e: 'ping_end', tick, slot: c.slot, team: TEAM[c.team], why: end });
      c.ping = 0;
    }
  }

  // 3. objectives: beetle mount/tug, pickups, deposits, kilns, stones
  const [bhw, bh] = Z.beetle;
  for (const p of order) {
    if (!p.alive || p.kiln >= 0 || p.riding || p.tug) continue;
    const [hw, h] = DIMS[p.form];
    if (p.form === 'matriarch') {
      for (let i = 0; i < s.kilns.length; i++) {
        const k = s.kilns[i];
        if (k.owner !== p.team && hit(p.x, p.y, hw, h, k.x, k.y, Z.kiln[0], Z.kiln[1])) {
          k.owner = p.team;
          ev.push({ e: 'kiln_claimed', tick, slot: p.slot, kiln: i, team: TEAM[p.team] });
        }
      }
      continue;
    }
    // Standing still beside a kiln: at our own it starts the upgrade (below) as if Up were held; at one our team
    // doesn't own it calls the Matriarch over once, since she flips kilns by touch.
    const still = !(p.prev & (B.L | B.R)) && Math.abs(p.vx) < fp(0.5) && (p.onGround || !isWalker(p.form));
    let atKiln = -1;
    if (still)
      for (let i = 0; i < s.kilns.length; i++)
        if (hit(p.x, p.y, hw, h, s.kilns[i].x, s.kilns[i].y, Z.kiln[0], Z.kiln[1])) {
          atKiln = i;
          break;
        }
    p.calm = still ? Math.min(p.calm + 1, 600) : 0;
    if (atKiln < 0) p.kw = 0;
    else if (p.kw < t.kilnPingWait + 1) p.kw++;
    if (atKiln >= 0 && s.kilns[atKiln].owner !== p.team && p.kw === t.kilnPingWait && p.ping === 0)
      ping(s, w, p, ev, true);
    // Boarding the beetle (or tugging an enemy rider off it) takes holding Down on it, so nobody boards by brushing
    // past it, and after hopping off it a firefly waits beetle.remountTicks before it can board again.
    // A seed carrier can ride too; the seed stays in hand (and drops if the rider is knocked off and dies).
    if (p.off > 0) p.off--;
    const onBeetle = hit(p.x, p.y, hw, h, bt.x, FLOOR, bhw, bh);
    if (onBeetle && !p.off && p.prev & B.D) {
      if (bt.rider < 0) {
        // the spawn shield is for getting away from the hearth, not for doing the team's work untouchable
        p.shield = 0;
        mount(s, p, ev);
        continue;
      }
      if (bt.rider >= 0 && bt.tugBy < 0 && s.players[bt.rider].team !== p.team) {
        bt.tugBy = p.slot;
        bt.tugT = t.tugTicks;
        p.tug = true;
        p.shield = 0;
        p.vx = 0;
        p.vy = 0;
        ev.push({ e: 'tug', tick, slot: p.slot, rider: bt.rider });
        continue;
      }
    }
    if (!p.carrying) {
      for (let i = 0; i < s.pods.length; i++) {
        const pod = s.pods[i];
        if (pod.seeds > 0 && hit(p.x, p.y, hw, h, pod.x, pod.y, Z.pod[0], Z.pod[1])) {
          // each pick restarts that pod's clock: its next seed is a full `regrowTicks` after the last pick (shown as a
          // ripening ring on the pod)
          pod.seeds--;
          pod.t = 0;
          p.carrying = true;
          p.shield = 0;
          ev.push({ e: 'seed_picked', tick, slot: p.slot, pod: i });
          break;
        }
      }
      if (!p.carrying)
        for (let i = 0; i < s.loose.length; i++) {
          const sd = s.loose[i];
          if (hit(p.x, p.y, hw, h, sd.x, sd.y, Z.seed[0], Z.seed[1])) {
            s.loose.splice(i, 1);
            p.carrying = true;
            p.shield = 0;
            ev.push({ e: 'seed_picked', tick, slot: p.slot, pod: -1 });
            break;
          }
        }
    } else {
      const hz = w.hearths[p.team];
      const inHearth = hit(p.x, p.y, hw, h, hz.x, hz.y, Z.hearth[0], Z.hearth[1]);
      // a walker deposits on arrival; an Ember flies through the hearth mouth on other errands, so it starts only
      // once it has hovered still there a moment (it used to get stuck depositing when it only meant to pass)
      const settled = isWalker(p.form) || p.dep > 0 || p.calm >= t.emberDepositStill;
      if (inHearth && settled) {
        // depositing takes a moment, and the carrier can be hit meanwhile (a fresh spawn's shield ends here too:
        // a carrier taken out at the hearth used to respawn beside its dropped seed and deposit it untouchable)
        if (p.dep === 0) ev.push({ e: 'deposit_start', tick, slot: p.slot });
        p.shield = 0;
        if (++p.dep < depositTicksOf(w, p.form)) continue;
        p.dep = 0;
        p.carrying = false;
        const full = socketsFor(w, s.players, p.team);
        s.hearth[p.team] = Math.min(full, s.hearth[p.team] + (moonset ? t.moonsetDep : 1));
        ev.push({ e: 'deposit', tick, slot: p.slot, team: TEAM[p.team], total: s.hearth[p.team], of: full });
        if (s.hearth[p.team] >= full) win(p.team, 'harvest');
      } else if (inHearth) {
        // an Ember settling in the hearth mouth: not at a kiln
      } else if ((isWalker(p.form) && p.prev & B.U) || p.kw >= t.kilnAutoWait) {
        // walkers hold Up (or stand still); an Ember only hovers still, since Up is how it climbs and flying past a
        // kiln with a seed used to re-forge it by accident
        for (let i = 0; i < s.kilns.length; i++) {
          const k = s.kilns[i];
          if (
            k.owner === p.team &&
            !(k.type === 'gossamer' ? p.swift : k.type === p.form) &&
            hit(p.x, p.y, hw, h, k.x, k.y, Z.kiln[0], Z.kiln[1])
          ) {
            p.kiln = i;
            p.kilnT = t.kilnTicks;
            p.kw = 0;
            p.shield = 0;
            p.carrying = false;
            p.x = k.x;
            p.y = k.y;
            p.vx = 0;
            p.vy = 0;
            ev.push({ e: 'kiln_enter', tick, slot: p.slot, kiln: i });
            break;
          }
        }
      }
    }
  }
  for (let i = 0; i < s.stones.length; i++) {
    const st = s.stones[i];
    let teams = 0;
    const on: number[] = [];
    for (const p of s.players) {
      if (!p.alive || p.form === 'matriarch' || p.riding || p.kiln >= 0) continue; // any firefly but the Matriarch lights stones
      const [hw, h] = DIMS[p.form];
      if (hit(p.x, p.y, hw, h, st.x, st.y, Z.stone[0], Z.stone[1])) {
        teams |= 1 << p.team;
        on.push(p.slot);
      }
    }
    const tm: number = teams === 1 ? 0 : teams === 2 ? 1 : -1;
    // contested (both teams on it): progress holds where it is, so taking out the challenger lets the lighting team
    // carry on; it resets only when nobody is left on the stone or the other team takes it over alone
    if (teams === 3) continue;
    if (tm >= 0 && st.owner !== tm) {
      if (st.progTeam !== tm) {
        st.progTeam = tm;
        st.prog = 0;
      }
      if (++st.prog >= t.stoneLight) {
        st.owner = tm;
        st.prog = 0;
        st.progTeam = -1;
        ev.push({ e: 'stone_lit', tick, stone: i, team: TEAM[tm as Team], slots: on });
      }
    } else {
      st.prog = 0;
      st.progTeam = -1;
    }
  }

  // 4. combat
  const kill = (victim: Player, by: number, cause: string) => {
    if (victim.shield <= 0 && !kills.has(victim.slot)) kills.set(victim.slot, { by, cause });
  };
  // a firefly inside a kiln can't attack, but it can be hit: upgrading is a risk
  const live = order.filter((p) => p.alive);
  const lanceBox = (a: Player) => lanceBoxOf(w, a.form, a.x, a.y, a.aimX, a.aimY);
  // a diving Matriarch reaches further than her body in the direction she dives: she out-ranges an Ember's lance
  const diveBox = (a: Player): [number, number, number, number] => {
    const [hw, h] = DIMS.matriarch,
      E = t.mDiveReach;
    let x = a.x,
      y = a.y,
      bw = hw,
      bh = h;
    if (a.dvx) {
      x = wrapX(x + Math.sign(a.dvx) * (E >> 1));
      bw += E >> 1;
    }
    if (a.dvy > 0) {
      y += E;
      bh += E;
    } else if (a.dvy < 0) bh += E;
    return [x, y, bw, bh];
  };
  for (const a of live)
    for (const b of live) {
      if (a.team === b.team || a.kiln >= 0) continue;
      const [ahw, ah] = DIMS[a.form],
        [bhw2, bh2] = DIMS[b.form];
      if (a.form === 'matriarch' && b.form === 'matriarch') {
        // Matriarch duels are settled once per pair, so they never both die: one wins, or they bounce apart.
        // Only a diving Matriarch can win. With both diving: the one clearly above wins; otherwise the one diving
        // at the other beats one diving elsewhere; two dives straight at each other (or both past) are a tie.
        if (a.slot < b.slot && (a.dive > 0 || b.dive > 0) && hit(a.x, a.y, ahw, ah, b.x, b.y, bhw2, bh2)) {
          const toward = (p: Player, q: Player) =>
            p.dive > 0 && p.dvx * wdx(p.x, q.x) + p.dvy * wdy(w.map, p.y, q.y) > 0;
          let win: Player | null;
          if (b.dive === 0) win = a;
          else if (a.dive === 0) win = b;
          else if (a.y + MATRIARCH_EDGE < b.y) win = a;
          else if (b.y + MATRIARCH_EDGE < a.y) win = b;
          else if (toward(a, b) !== toward(b, a)) win = toward(a, b) ? a : b;
          else win = null;
          if (win) {
            const lose = win === a ? b : a;
            kill(lose, win.slot, 'dive');
            win.diveHit = 1;
          } else {
            const dir = wdx(a.x, b.x) >= 0 ? 1 : -1; // push each away from the other
            for (const q of [a, b]) {
              q.dive = 0;
              q.diveHit = 1;
              q.diveCd = t.mDiveCd;
              q.kb = 10;
              q.kvx = (q === a ? -dir : dir) * t.lBounce;
            }
            ev.push({ e: 'clash', tick, a: a.slot, b: b.slot });
          }
        }
      } else if (
        a.form === 'matriarch' &&
        a.dive > 0 &&
        (() => {
          const [x, y, w2, h2] = diveBox(a);
          return hit(x, y, w2, h2, b.x, b.y, bhw2, bh2);
        })()
      ) {
        kill(b, a.slot, 'dive');
        a.diveHit = 1;
      }
      if (a.form === 'lance' && a.strike > 0) {
        const [lx, ly, lhw, lh] = lanceBox(a);
        if (hit(lx, ly, lhw, lh, b.x, b.y, bhw2, bh2)) {
          const clashing =
            b.form === 'lance' &&
            b.strike > 0 &&
            a.aimX * b.aimX + a.aimY * b.aimY < 0 &&
            (() => {
              const [x2, y2, w2, h2] = lanceBox(b);
              return hit(x2, y2, w2, h2, a.x, a.y, ahw, ah);
            })();
          if (clashing) {
            if (a.slot < b.slot) {
              const dir = wdx(a.x, b.x) >= 0 ? 1 : -1; // push each away from the other
              for (const q of [a, b]) {
                q.strike = 0;
                q.kb = 8;
                q.kvx = (q === a ? -dir : dir) * t.lBounce;
              }
              ev.push({ e: 'clash', tick, a: a.slot, b: b.slot });
            }
          } else if (!(b.form === 'matriarch' && b.dive > 0 && a.strike <= t.strikeTicks - t.lSnap))
            kill(b, a.slot, 'lance'); // a held-out lance doesn't stop a dive: only the first frames of a thrust do
        }
      }
    }
  for (let i = s.bolts.length - 1; i >= 0; i--) {
    const bo = s.bolts[i];
    bo.x = wrapX(bo.x + bo.vx);
    bo.y += bo.vy;
    if (w.map.wrapY) bo.y = wrapY(bo.y);
    let gone = --bo.ttl <= 0 || stopsBolt(w.map, bo.x, bo.y);
    if (!gone)
      for (const b of live) {
        if (b.team === bo.team) continue;
        // a diving Matriarch bats away a bolt that meets her head-on
        const [mhw, mh] = DIMS.matriarch;
        const dvx = Math.sign(b.dvx),
          dvy = Math.sign(b.dvy);
        if (
          b.form === 'matriarch' &&
          b.dive > 0 &&
          dvx * Math.sign(bo.vx) + dvy * Math.sign(bo.vy) < 0 &&
          dvx * Math.sign(wdx(b.x, bo.x)) + dvy * Math.sign(wdy(w.map, b.y - (mh >> 1), bo.y)) > 0
        ) {
          const hw = mhw,
            h = mh;
          if (hit(b.x, b.y, hw + fp(6), h, bo.x, bo.y + Z.bolt[1] / 2, Z.bolt[0], Z.bolt[1])) {
            gone = true;
            ev.push({ e: 'block', tick, slot: b.slot });
            break;
          }
        }
        if (b.form === 'lance' && b.strike > 0) {
          const [lx, ly, lhw, lh] = lanceBox(b);
          if (hit(lx, ly, lhw, lh, bo.x, bo.y + Z.bolt[1] / 2, Z.bolt[0], Z.bolt[1])) {
            gone = true;
            ev.push({ e: 'block', tick, slot: b.slot });
            break;
          }
        }
        const [hw, h] = DIMS[b.form];
        if (hit(b.x, b.y, hw, h, bo.x, bo.y + Z.bolt[1] / 2, Z.bolt[0], Z.bolt[1])) {
          kill(b, bo.owner, 'flare');
          gone = true;
          break;
        }
      }
    if (gone) s.bolts.splice(i, 1);
  }
  // a lance and a dive that land on the same tick: the Matriarch wins the trade
  for (const [slot, k] of kills)
    if (
      s.players[slot].form === 'matriarch' &&
      k.cause === 'lance' &&
      kills.get(k.by)?.by === slot &&
      kills.get(k.by)?.cause === 'dive'
    )
      kills.delete(slot);
  for (const [slot, k] of kills) die(s, w, s.players[slot], k.by, k.cause, ev, win);

  // 5. world upkeep
  const regrow = regrowFor(w, s.players);
  for (const pod of s.pods)
    if (pod.seeds < t.podMax && ++pod.t >= regrow) {
      pod.seeds++;
      pod.t = 0;
    }
  // seed floor: a team's half (its pods and loose seeds, not the centre pod) never stays empty for long. Below
  // `pod.sideFloor` seeds, the pod on that half closest to growing grows within `pod.floorTicks`
  if (t.podFloor > 0)
    for (let side = 0; side < 2; side++) {
      let have = 0,
        best = -1;
      for (let i = 0; i < s.pods.length; i++) {
        const pod = s.pods[i];
        if (podSide(w, pod.x) !== side) continue;
        have += pod.seeds;
        if (pod.seeds < t.podMax && (best < 0 || pod.t > s.pods[best].t)) best = i;
      }
      for (const sd of s.loose) if (podSide(w, sd.x) === side) have++;
      if (have < t.podFloor && best >= 0 && s.pods[best].t >= t.podFloorTicks) {
        s.pods[best].seeds++;
        s.pods[best].t = 0;
      }
    }
  for (const sd of s.loose) {
    if (sd.roll > 0) sd.roll--;
    if (sd.roll === 0) sd.vx = 0;
    if (sd.onGround && sd.vx === 0) continue;
    sd.vy = Math.min(sd.vy + t.gGrav, t.gMaxFall);
    moveBody(w, sd, Z.seed[0], Z.seed[1]);
    if (!sd.onGround || sd.vx === 0) continue;
    // a rolling seed stops once it has dropped off the ledge it first landed on (or met a wall, which zeroed vx)
    if (sd.ledge < 0) sd.ledge = sd.y;
    else if (sd.y > sd.ledge + ROLL_DROP) sd.roll = 0;
  }
  const o0 = s.stones.length > 0 ? s.stones[0].owner : -1;
  if (o0 >= 0 && s.stones.every((st) => st.owner === o0)) {
    if (s.cTeam !== o0) {
      s.cTeam = o0;
      s.cT = 0;
    }
    if (++s.cT >= holdFor(w, s.players, o0)) win(o0, 'constellation');
  } else {
    s.cTeam = -1;
    s.cT = 0;
  }

  // 6. daybreak: the night has to end. At daybreak the team further along its races wins (see raceLeader); dead even
  // means overtime, where the first team to pull ahead wins; still even when overtime runs out, a seeded coin decides.
  if (s.winner < 0 && tick >= t.daybreak) {
    const lead = raceLeader(s, w);
    if (lead >= 0) win(lead, 'daybreak', { overtime: tick > t.daybreak });
    else if (tick >= t.daybreak + t.overtime)
      win((s.rng >>> 9) & 1, 'daybreak', { overtime: true, coin: true });
    else if (tick === t.daybreak) ev.push({ e: 'overtime', tick, ticks: t.overtime });
  }

  for (const e of ev) e.tick = tick;
  return ev;
}

/**
 * A firefly asks its Matriarch to come by (protection, flipping a kiln...). Any number can ping at once, busy or not;
 * she picks whom to answer. The event says if she was busy at that moment (taken out, diving, or dueling the rival
 * Matriarch) so the caller knows not to count on her. Pinging again cancels.
 */
function ping(s: State, w: World, p: Player, ev: Ev[], auto = false) {
  if (p.ping > 0) {
    p.ping = 0;
    ev.push({ e: 'ping_end', tick: s.tick, slot: p.slot, team: TEAM[p.team], why: 'cancelled' });
    return;
  }
  const q = s.players.find((x) => x.team === p.team && x.form === 'matriarch');
  const rival = s.players.find((x) => x.team !== p.team && x.form === 'matriarch');
  const busy =
    !q || !q.alive
      ? 'down'
      : q.dive > 0
        ? 'diving'
        : rival &&
            rival.alive &&
            Math.abs(wdx(q.x, rival.x)) < w.tun.pingDuel &&
            Math.abs(wdy(w.map, rival.y, q.y)) < w.tun.pingDuel
          ? 'dueling'
          : '';
  p.ping = w.tun.pingTicks;
  ev.push({
    e: 'ping',
    tick: s.tick,
    slot: p.slot,
    team: TEAM[p.team],
    ...(busy ? { busy } : {}),
    ...(auto ? { auto: true } : {}),
    x: Math.round(p.x / FP),
    y: Math.round(p.y / FP),
  });
}

function mount(s: State, p: Player, ev: Ev[]) {
  s.beetle.rider = p.slot;
  p.riding = true;
  p.vx = 0;
  p.vy = 0;
  ev.push({ e: 'beetle_mount', tick: s.tick, slot: p.slot });
}

function die(
  s: State,
  w: World,
  p: Player,
  by: number,
  cause: string,
  ev: Ev[],
  win: (t: number, b: WinBy) => void,
) {
  if (!p.alive) return;
  ev.push({
    e: 'kill',
    tick: s.tick,
    victim: p.slot,
    by,
    cause,
    form: p.form,
    x: Math.round(p.x / FP),
    y: Math.round(p.y / FP),
  });
  p.alive = false;
  p.dep = 0;
  p.dive = 0;
  p.strike = 0;
  p.kb = 0;
  p.vx = 0;
  p.vy = 0;
  p.kiln = -1;
  p.kilnT = 0;
  p.kw = 0;
  p.calm = 0;
  p.off = 0;
  const bt = s.beetle;
  if (bt.tugBy === p.slot) {
    bt.tugBy = -1;
    bt.tugT = 0;
  }
  if (bt.rider === p.slot) {
    bt.rider = -1;
    if (bt.tugBy >= 0) {
      s.players[bt.tugBy].tug = false;
      bt.tugBy = -1;
      bt.tugT = 0;
    }
  }
  p.riding = false;
  p.tug = false;
  if (p.form === 'matriarch') {
    s.wicks[p.team]--;
    ev.push({ e: 'wick_lost', tick: s.tick, team: TEAM[p.team], left: s.wicks[p.team] });
    if (s.wicks[p.team] <= 0) win(1 - p.team, 'snuff');
    p.respawn = w.tun.mRespawn;
  } else {
    if (p.carrying && s.loose.length < 24) s.loose.push(droppedSeed(w, p));
    p.carrying = false;
    p.form = 'glimmer';
    p.swift = false;
    p.respawn = w.tun.gRespawn;
  }
}

/** how far below its first landing a rolling seed must drop to count as off the hearth's ledge */
const ROLL_DROP = fp(30);

/**
 * The seed a carrier drops when taken out. In or just above its own hearth's mouth it is knocked toward the centre and
 * rolls until it drops off the hearth's ledge: a carrier taken out there used to respawn beside its seed, still
 * shielded, and deposit it. `tests/sim.test.ts` checks it leaves the ledge on every map.
 */
export function droppedSeed(w: World, p: Player): State['loose'][number] {
  const hz = w.hearths[p.team];
  const [hw, h] = DIMS[p.form];
  const hit = w.map.wrapY ? boxHitY : boxHit;
  const atHearth = hit(p.x, p.y, hw, h, hz.x, hz.y, Z.hearth[0] + HEARTH_MARGIN, Z.hearth[1]);
  const towardCentre = wdx(hz.x, WIDTH / 2) >= 0 ? 1 : -1;
  return {
    x: p.x,
    y: p.y - fp(6),
    vx: atHearth ? towardCentre * ROLL_SPEED : 0,
    vy: -fp(3),
    onGround: false,
    drop: 0,
    roll: atHearth ? ROLL_TICKS : 0,
    ledge: -1,
  };
}
const HEARTH_MARGIN = fp(60);
const ROLL_SPEED = fp(4);
/** at most 4 s of rolling, so a seed on a ledge that never ends (round the wrap) still comes to rest */
const ROLL_TICKS = 240;

/**
 * What holding Down would do for this firefly at the beetle right now: 'ride' (board it), 'tug' (start pulling an
 * enemy rider off) or '' (nothing: not touching it, waiting out the remount time, or a Matriarch). Read-only; the HUD,
 * phones and bots use it to show and plan the prompt.
 */
export function beetleAction(s: State, w: World, p: Player, margin = 0): 'ride' | 'tug' | '' {
  if (!p.alive || p.form === 'matriarch' || p.riding || p.tug || p.kiln >= 0 || p.off > 0) return '';
  const bt = s.beetle,
    [hw, h] = DIMS[p.form];
  // `margin` (fp) widens the zone sideways, to prompt before a player gets there (and before a mushroom beside it)
  if (!(w.map.wrapY ? boxHitY : boxHit)(p.x, p.y, hw, h, bt.x, FLOOR, Z.beetle[0] + margin, Z.beetle[1]))
    return '';
  if (bt.rider < 0) return 'ride';
  return bt.tugBy < 0 && s.players[bt.rider].team !== p.team ? 'tug' : '';
}

/** Darkness is visual only. Used by the renderer and by bots so they see what players see. */
export function isDark(s: State, w: World): boolean {
  return s.tick % w.tun.darkCycle >= w.tun.darkCycle >> 1;
}
export function visibleTo(s: State, w: World, viewerTeam: number, p: Player): boolean {
  if (viewerTeam < 0 || p.team === viewerTeam || !isDark(s, w)) return true;
  if (!isWalker(p.form) || p.carrying || p.riding) return true;
  const R2 = w.tun.revealR * w.tun.revealR;
  const near = (x: number, y: number) => {
    const dx = wdx(x, p.x),
      dy = wdy(w.map, p.y, y);
    return dx * dx + dy * dy < R2;
  };
  for (const q of s.players) if (q.alive && q.team === viewerTeam && near(q.x, q.y)) return true;
  for (const l of w.lanterns) if (near(l.x, l.y)) return true;
  return false;
}

/** One race point = 1/1000 of a race. */
export const RACE = 1000;
/**
 * Each team's progress on its four races in whole race points (integers, so the sim can judge with it), best race
 * first. Same measures as progress().
 */
export function raceScores(s: State, w: World): [number[], number[]] {
  const start = fp(960);
  const owned = (tm: number) => s.stones.filter((x) => x.owner === tm).length;
  const sc = (tm: number) => {
    const wk = wicksFor(w, s.players, 1 - tm);
    const proc =
      tm === 0
        ? fdiv(Math.max(0, start - s.beetle.x) * RACE, start - w.gateX[0])
        : fdiv(Math.max(0, s.beetle.x - start) * RACE, w.gateX[1] - start);
    return [
      fdiv((wk - s.wicks[1 - tm]) * RACE, wk),
      fdiv(s.hearth[tm] * RACE, socketsFor(w, s.players, tm)),
      Math.min(RACE, proc),
      fdiv(owned(tm) * RACE, Math.max(1, s.stones.length)),
    ].sort((a, b) => b - a);
  };
  return [sc(0), sc(1)];
}
/** The team further along: compare best races, then second best, and so on. -1 when dead even. */
export function raceLeader(s: State, w: World): number {
  const [a, b] = raceScores(s, w);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 0 : 1;
  return -1;
}

/** Race progress 0..1 per team, used by HUD, bots and stats. */
export function progress(s: State, w: World) {
  const start = fp(960);
  const proc = (team: number) =>
    team === 0
      ? Math.max(0, start - s.beetle.x) / (start - w.gateX[0])
      : Math.max(0, s.beetle.x - start) / (w.gateX[1] - start);
  return [0, 1].map((tm) => ({
    snuff: (wicksFor(w, s.players, 1 - tm) - s.wicks[1 - tm]) / wicksFor(w, s.players, 1 - tm),
    harvest: s.hearth[tm] / socketsFor(w, s.players, tm),
    procession: proc(tm),
    constellation: s.stones.filter((x) => x.owner === tm).length / Math.max(1, s.stones.length),
  }));
}
