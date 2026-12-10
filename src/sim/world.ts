// Static, immutable match data: map, compiled tuning, derived object positions.
// Everything here is integer fixed-point (1/256 px). Never mutated by step().
import nightGarden from '../../assets/maps/night_garden.json';
import hollowOak from '../../assets/maps/hollow_oak.json';
import fireflySteps from '../../assets/maps/firefly_steps.json';
import rootfall from '../../assets/maps/rootfall.json';
import toadstoolRing from '../../assets/maps/toadstool_ring.json';
import tuningJson from '../../data/tuning.json';

export const FP = 256;
export const TILE = 40 * FP;
export const WIDTH = 1920 * FP;
export const HEIGHT = 1080 * FP;
export const FLOOR = 1040 * FP;
export const fp = (px: number) => Math.round(px * FP);
export const fdiv = (a: number, b: number) => Math.floor(a / b);

export interface MapObj {
  id: string;
  type: string;
  team?: 'dusk' | 'dawn';
  kiln?: 'lance' | 'flare' | 'gossamer';
  x: number;
  y: number;
  track?: number[];
}
export interface GameMap {
  id: string;
  name: string;
  tileSize: number;
  width: number;
  height: number;
  tiles: string[];
  objects: MapObj[];
  /** top and bottom wrap too: fall through a gap in the floor and come back in at the top (and fly up out of the top through it) */
  wrapY?: boolean;
  /** art set for the renderer only (bark walls, hanging vines); the sim ignores it */
  theme?: string;
  spawns: Record<'dusk' | 'dawn', { matriarch: [number, number]; glimmers: [number, number][] }>;
}

export type TuningJson = typeof tuningJson;

export function compileTuning(t: TuningJson) {
  return {
    gRun: fp(t.glimmer.run),
    gRunCarry: fp(t.glimmer.runCarrying),
    gJump: fp(t.glimmer.jumpVel),
    gGrav: fp(t.glimmer.gravity),
    gMaxFall: fp(t.glimmer.maxFall),
    gRespawn: t.glimmer.respawnTicks,
    coyote: t.glimmer.coyoteTicks,
    jumpBuffer: t.glimmer.jumpBufferTicks,
    apexVel: fp(t.glimmer.apexVel),
    apexGrav: fp(t.glimmer.gravity * t.glimmer.apexGravity),
    jumpCut: fp(t.glimmer.jumpCutVel),
    sRun: fp(t.gossamer.run),
    sGlide: fp(t.gossamer.glideMaxFall),
    eRun: fp(t.ember.run),
    eRunSwift: fp(t.ember.swiftRun),
    eRunCarry: fp(t.ember.carryRun),
    eRunSwiftCarry: fp(t.ember.swiftCarryRun),
    eFlap: fp(t.ember.flapVel),
    eGrav: fp(t.ember.gravity),
    eMaxFall: fp(t.ember.maxFall),
    eFloat: fp(t.ember.floatFall),
    eBrake: t.ember.floatBrake,
    lReach: fp(t.lance.reach),
    lCd: t.lance.cooldownTicks,
    lBounce: fp(t.lance.clashBounce),
    strikeTicks: 10,
    lSnap: t.lance.snapTicks,
    fSpeed: fp(t.flare.boltSpeed),
    fSpeedDiag: fp(t.flare.boltSpeed * 0.7071),
    fTtl: Math.round(t.flare.boltRange / t.flare.boltSpeed),
    fRecharge: t.flare.rechargeTicks,
    mRun: fp(t.matriarch.run),
    mFlap: fp(t.matriarch.flapVel),
    mGrav: fp(t.matriarch.gravity),
    mMaxFall: fp(t.matriarch.maxFall),
    mFloat: fp(t.matriarch.floatFall),
    mBrake: t.matriarch.floatBrake,
    mDive: fp(t.matriarch.diveSpeed),
    mDiveDiag: fp(t.matriarch.diveSpeed * 0.7071),
    mDiveTicks: t.matriarch.diveTicks,
    mDiveCd: t.matriarch.diveCooldownTicks,
    mDiveReach: fp(t.matriarch.diveReachBonus),
    wicks: t.matriarch.wicks,
    bigWicks: t.matriarch.bigTeamWicks,
    bigTeam: t.matriarch.bigTeamSize,
    midWicks: t.matriarch.midTeamWicks,
    midTeam: t.matriarch.midTeamSize,
    mRespawn: t.matriarch.respawnTicks,
    kilnTicks: t.kiln.transformTicks,
    kilnAutoWait: t.kiln.autoTicks,
    kilnPingWait: t.ping.kilnWaitTicks,
    pingTicks: t.ping.ticks,
    pingAnswer: fp(t.ping.answerPx),
    pingDuel: fp(t.ping.duelPx),
    podRegrow: t.pod.regrowTicks,
    podRegrowLess: t.pod.regrowLessPerGlimmer,
    podFloor: t.pod.sideFloor,
    podFloorTicks: t.pod.floorTicks,
    podMax: t.pod.maxSeeds,
    podStart: t.pod.startSeeds,
    shield: t.spawnShieldTicks,
    socketsBase: t.hearth.socketsBase,
    socketsPer: t.hearth.socketsPerGlimmer,
    depositTicks: t.hearth.depositTicks,
    emberDepositTicks: t.hearth.emberDepositTicks,
    emberDepositStill: t.hearth.emberStillTicks,
    beetle: fp(t.beetle.speed),
    beetleFast: fp(t.beetle.speed * t.moonset.beetleSpeedMultiplier),
    tugTicks: t.beetle.tugTicks,
    beetleRemount: t.beetle.remountTicks,
    stoneLight: t.moonstone.lightTicks,
    stoneHold: t.moonstone.holdAllTicks,
    stoneHoldLess: t.moonstone.holdLessPerGlimmer,
    darkCycle: t.darkness.cycleTicks,
    revealR: fp(t.darkness.revealRadius),
    moonsetStart: t.moonset.startTicks,
    moonsetDep: t.moonset.depositMultiplier,
    daybreak: t.daybreak.startTicks,
    overtime: t.daybreak.overtimeTicks,
    bounce: fp(t.mushroom.bounceVel),
  };
}
export type Tun = ReturnType<typeof compileTuning>;

export interface World {
  map: GameMap;
  tun: Tun;
  tuningVersion: string;
  tuningHash: string;
  hearths: [{ x: number; y: number }, { x: number; y: number }];
  gateX: [number, number]; // beetle reaches <= gateX[0] -> dusk wins, >= gateX[1] -> dawn wins
  lanterns: { x: number; y: number }[];
}

export function strHash(str: string): string {
  let h1 = 0x811c9dc5,
    h2 = 0x9747b28c;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 13;
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/** every playable map, by id (a match header names its map, so replays rebuild the same world) */
export const MAPS: Record<string, GameMap> = Object.fromEntries(
  [nightGarden, hollowOak, fireflySteps, rootfall, toadstoolRing].map((m) => [m.id, m as unknown as GameMap]),
);
export const DEFAULT_MAP = 'night_garden';

/** Tuning overrides by dotted key ("pod.regrowTicks"), as a match header carries them (`Header.tune`). */
export type TuneOverrides = Record<string, number>;

/** One number of data/tuning.json that players may change for a match (the Advanced rules menu). */
export interface TuningKnob {
  /** dotted key into data/tuning.json */
  key: string;
  min: number;
  max: number;
  step: number;
  /** how a menu shows it: a plain count, ticks (shown as seconds) or px per tick */
  unit: 'count' | 'ticks' | 'speed';
}

/**
 * The adjustable rules, with the range each stays playable in. A key that is not listed here cannot be overridden:
 * overrides come from saved settings and from other players, so they are never trusted as they stand.
 */
export const TUNING_KNOBS: TuningKnob[] = [
  { key: 'matriarch.wicks', min: 1, max: 12, step: 1, unit: 'count' },
  { key: 'matriarch.midTeamWicks', min: 1, max: 12, step: 1, unit: 'count' },
  { key: 'matriarch.bigTeamWicks', min: 1, max: 12, step: 1, unit: 'count' },
  { key: 'matriarch.respawnTicks', min: 60, max: 900, step: 30, unit: 'ticks' },
  { key: 'glimmer.respawnTicks', min: 30, max: 600, step: 30, unit: 'ticks' },
  { key: 'hearth.socketsBase', min: 2, max: 30, step: 1, unit: 'count' },
  { key: 'hearth.socketsPerGlimmer', min: 0, max: 15, step: 1, unit: 'count' },
  { key: 'pod.startSeeds', min: 0, max: 2, step: 1, unit: 'count' },
  { key: 'pod.regrowTicks', min: 300, max: 3600, step: 60, unit: 'ticks' },
  { key: 'beetle.speed', min: 0.1, max: 0.6, step: 0.01, unit: 'speed' },
  { key: 'moonstone.lightTicks', min: 60, max: 600, step: 30, unit: 'ticks' },
  { key: 'moonstone.holdAllTicks', min: 300, max: 2400, step: 60, unit: 'ticks' },
];

type TuningGroups = Record<string, Record<string, number>>;

/** The value data/tuning.json ships for a knob's key. */
export function defaultTuning(key: string): number {
  const [group, field] = key.split('.');
  // tuning.json is groups of named numbers; knob keys only ever name those
  return (tuningJson as unknown as TuningGroups)[group][field];
}

/**
 * Overrides as a match may use them: only known knobs, each a finite number snapped to its step and kept inside its
 * range, and none that equals the shipped value. Anything else is dropped.
 */
export function cleanOverrides(raw: unknown): TuneOverrides {
  const clean: TuneOverrides = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clean;
  }
  const given = raw as Record<string, unknown>;
  for (const knob of TUNING_KNOBS) {
    const value = given[knob.key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }
    const clamped = Math.min(knob.max, Math.max(knob.min, value));
    // toFixed: a 0.01 step must not leave 0.30000000000000004, or two screens could hash different tunings
    const snapped = Number((Math.round(clamped / knob.step) * knob.step).toFixed(4));
    if (snapped !== defaultTuning(knob.key)) {
      clean[knob.key] = snapped;
    }
  }
  return clean;
}

/** The world for a match on `map` with a header's tuning overrides (none: the shipped tuning). */
export function worldFor(map: GameMap | string, overrides?: TuneOverrides): World {
  const clean = cleanOverrides(overrides);
  if (Object.keys(clean).length === 0) {
    return makeWorld(map);
  }
  const tuning = structuredClone(tuningJson) as unknown as TuningGroups;
  for (const [key, value] of Object.entries(clean)) {
    const [group, field] = key.split('.');
    tuning[group][field] = value;
  }
  return makeWorld(map, tuning as unknown as TuningJson);
}

export function makeWorld(mapOrId: GameMap | string = DEFAULT_MAP, tuning: TuningJson = tuningJson): World {
  const map = typeof mapOrId === 'string' ? MAPS[mapOrId] : mapOrId;
  if (!map) throw new Error(`unknown map ${mapOrId}`);
  const obj = (pred: (o: MapObj) => boolean) => map.objects.filter(pred);
  const h = (team: string) => {
    const o = obj((o) => o.type === 'hearth' && o.team === team)[0];
    return { x: fp(o.x), y: fp(o.y) };
  };
  const beetle = obj((o) => o.type === 'beetle')[0];
  const track = beetle.track ?? [120, 1800];
  return {
    map,
    tun: compileTuning(tuning),
    tuningVersion: tuning.version,
    tuningHash: strHash(JSON.stringify(tuning)),
    hearths: [h('dusk'), h('dawn')],
    gateX: [fp(track[0]), fp(track[1])],
    lanterns: obj((o) => o.type === 'lantern_post').map((o) => ({ x: fp(o.x), y: fp(o.y) - fp(130) })),
  };
}

/** stone and mushroom caps block from every side; branches only from above (and flyers' heads from below) */
export const isSolid = (t: string) => t === '#' || t === '^';
/**
 * A branch ('=') is a slab this thick along the top of its tile (the art is 16 px tall), not the whole tile: you land
 * on its top, a flyer bumps its head on its underside, and a bolt only stops when it meets the slab. The rest of the
 * tile is open air, so a beetle rider just below a low branch can still be reached from the side and from below.
 */
export const BRANCH = 16 * FP;
/** what stops a Flare bolt at (x, y): anything solid, and a branch's slab from either side, so ledges give cover from shots */
export function stopsBolt(m: GameMap, x: number, y: number): boolean {
  const t = tileAt(m, fdiv(x, TILE), fdiv(y, TILE));
  return isSolid(t) || (t === '=' && y - fdiv(y, TILE) * TILE < BRANCH);
}

export function tileAt(m: GameMap, col: number, row: number): string {
  if (m.wrapY) row = ((row % m.height) + m.height) % m.height;
  else if (row < 0) return '.';
  else if (row >= m.height) return '#';
  const c = ((col % m.width) + m.width) % m.width;
  return m.tiles[row][c];
}

/** shortest signed horizontal delta from a to b on the wrapping screen */
export function wdx(a: number, b: number): number {
  let d = b - a;
  if (d > WIDTH / 2) d -= WIDTH;
  else if (d < -WIDTH / 2) d += WIDTH;
  return d;
}
export const wrapX = (x: number) => ((x % WIDTH) + WIDTH) % WIDTH;
export const wrapY = (y: number) => ((y % HEIGHT) + HEIGHT) % HEIGHT;
/** shortest signed vertical delta from a to b: across the top/bottom edge only on maps that wrap vertically */
export function wdy(m: GameMap, a: number, b: number): number {
  let d = b - a;
  if (m.wrapY) {
    if (d > HEIGHT / 2) d -= HEIGHT;
    else if (d < -HEIGHT / 2) d += HEIGHT;
  }
  return d;
}

/** boxes are (centre x, bottom y, half width, height) */
export function boxHit(
  ax: number,
  ay: number,
  ahw: number,
  ah: number,
  bx: number,
  by: number,
  bhw: number,
  bh: number,
): boolean {
  return Math.abs(wdx(ax, bx)) < ahw + bhw && ay - ah < by && by - bh < ay;
}
/** boxHit on a map that wraps vertically: compares b against a's nearest vertical copy */
export function boxHitY(
  ax: number,
  ay: number,
  ahw: number,
  ah: number,
  bx: number,
  by: number,
  bhw: number,
  bh: number,
): boolean {
  let d = by - ay;
  if (d > HEIGHT / 2) d -= HEIGHT;
  else if (d < -HEIGHT / 2) d += HEIGHT;
  return boxHit(ax, ay, ahw, ah, bx, ay + d, bhw, bh);
}
