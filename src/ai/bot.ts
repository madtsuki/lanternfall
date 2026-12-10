// Bot players. A bot reads the State (filtered by visibleTo, unless cheatVision) and returns an input mask,
// exactly like a human controller. Personality = what it wants; skill tier = how fast and precisely it acts.
import botsJson from '../../data/bots.json';
import {
  World,
  TILE,
  BRANCH,
  FP,
  fp,
  fdiv,
  tileAt,
  isSolid,
  wdx,
  wdy,
  wrapX,
  FLOOR,
  boxHit,
  boxHitY,
} from '../sim/world';
import {
  B,
  State,
  Player,
  dims,
  isWalker,
  visibleTo,
  progress,
  onPlatform,
  lanceBoxOf,
  boltClear,
  socketsFor,
} from '../sim/sim';
import { Nav, Navs, navsFor, nodeFor, nodeNear, route, actMask, Edge, simulateFrom } from './nav';
import { flyWaypoint } from './flynav';

type Obj = { snuff: number; harvest: number; procession: number; constellation: number };
export interface Personality {
  id: string;
  name: string;
  aggression: number;
  greed: number;
  risk: number;
  focus: number;
  teamwork: number;
  caution: number;
  vengeful: number;
  objectives: Obj;
  adaptive: boolean;
  policy?: string;
}
/** `iq`: game sense, 0-1 (data/bots.json skillDoc): how well the bot reads the board and weighs risk */
export interface Skill {
  reactionMs: number;
  aimNoisePx: number;
  apm: number;
  iq: number;
}
export type Tier = 'bronze' | 'silver' | 'gold';

const raw = botsJson as unknown as {
  personalities: (Personality & {
    aggression: number | null;
    objectives: Obj | null;
    skillOverride?: Skill;
  })[];
  skillTiers: Record<Tier, Skill>;
};
export const SKILLS = raw.skillTiers;
export const PERSONALITIES: Personality[] = raw.personalities.map((p) =>
  p.objectives
    ? (p as Personality)
    : {
        ...p,
        aggression: 0.5,
        greed: 0.5,
        risk: 0.5,
        focus: 0.3,
        teamwork: 0.6,
        caution: 0.5,
        vengeful: 0.5,
        adaptive: true,
        objectives: { snuff: 0.25, harvest: 0.25, procession: 0.25, constellation: 0.25 }, // Mirror falls back to Opportunist until trained
      },
);
export const personality = (id: string) => PERSONALITIES.find((p) => p.id === id) ?? PERSONALITIES[0];
const overrides = Object.fromEntries(
  raw.personalities.filter((p) => p.skillOverride).map((p) => [p.id, p.skillOverride!]),
);

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type GoalKind =
  'seed' | 'deposit' | 'kiln' | 'beetle' | 'stone' | 'hunt' | 'claim' | 'ride' | 'flee' | 'idle' | 'answer';
interface Goal {
  k: GoalKind;
  x: number;
  y: number;
  target: number;
  score: number;
  hold?: number;
}

export type BotMem = Record<string, unknown> & { goal: Goal; noise: number[]; hist: unknown[] };

export class Bot {
  readonly p: Personality;
  readonly skill: Skill;
  goal: Goal = { k: 'idle', x: 0, y: 0, target: -1, score: 0 };
  intent = 'idle';
  /** rng state is a plain number so a rollback can restore it */
  private rs: number;
  private rng(): number {
    const a = (this.rs = (this.rs + 0x6d2b79f5) >>> 0);
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private think = 0;
  private edge: Edge | null = null;
  private from = -1;
  private k = 0;
  private aligned = false;
  private edgeNav: Nav | null = null;
  private stuck = 0;
  private lastX = 0;
  /** aim error, refreshed each think: [x, y] for aiming, [x, y] for judging a dive's distance (a player misjudges it) */
  private noise = [0, 0, 0, 0];
  /** recent player positions: reflexes see the world `lag` ticks late, like a human */
  private hist: {
    x: number;
    y: number;
    dive: number;
    diveCd: number;
    alive: boolean;
    dvx: number;
    dvy: number;
  }[][] = [];
  private dodge = 0;
  private dodgeMask = 0;
  private calm = 0;
  /** duel fatigue: after a stalemate with the rival Matriarch, go do something else for a while */
  private duel = 0;
  private bored = 0;
  private boredOf = -1;
  private wary = -1;
  /** ticks before this bot may ping its Matriarch again */
  private pingCd = 0;
  /** a kiln a teammate pinged us to, waiting by it: claim it even after the ping is answered (ticks left) */
  private favor = -1;
  private favorT = 0;
  /** standoff with the rival Matriarch: ticks spent held off by her reach; past a limit we commit to the goal anyway */
  private held = 0;
  private commit = 0;
  /** Matriarch grudge: the enemy who just took out a teammate, and ticks left to go after them */
  private grudge = -1;
  private grudgeT = 0;
  /** after a dive, a pause before the next one at the same target: a player takes a moment to line up again */
  private redive = 0;
  /** how much rides on the current goal (the target's threat, see threatOf), and whether it's worth a wick: when
   * `press` is set a Matriarch goes in past the rival's reach instead of keeping her distance */
  private stake = 0;
  private press = false;
  /** the rival dive we have already decided whether to answer (her slot), and the answer */
  private counter = -1;
  private counterGo = false;
  /** this think, the bot plays the angles: waits by its goal instead of backing off, comes in from the rival's far side
   * (rolled each think against iq) */
  private sharp = false;
  private get iq() {
    return this.skill.iq ?? 0.6;
  }
  private get lag() {
    return Math.max(3, Math.round(this.skill.reactionMs / 16.7));
  }
  constructor(
    readonly slot: number,
    personalityId: string,
    tier: Tier,
    seed: number,
    readonly cheatVision = false,
  ) {
    this.p = personality(personalityId);
    this.skill = overrides[personalityId] ?? SKILLS[tier];
    this.rs = (seed * 7919 + slot * 104729 + 1) >>> 0;
  }

  /** Everything act() mutates, so rollback netcode can rewind a bot with the state (AGENTS.md §3). */
  save(): BotMem {
    return {
      goal: { ...this.goal },
      intent: this.intent,
      rs: this.rs,
      think: this.think,
      edge: this.edge,
      from: this.from,
      k: this.k,
      aligned: this.aligned,
      edgeNav: this.edgeNav,
      stuck: this.stuck,
      lastX: this.lastX,
      noise: this.noise.slice(),
      hist: this.hist.slice(),
      dodge: this.dodge,
      dodgeMask: this.dodgeMask,
      calm: this.calm,
      duel: this.duel,
      bored: this.bored,
      boredOf: this.boredOf,
      wary: this.wary,
      pingCd: this.pingCd,
      favor: this.favor,
      favorT: this.favorT,
      held: this.held,
      commit: this.commit,
      grudge: this.grudge,
      grudgeT: this.grudgeT,
      redive: this.redive,
      stake: this.stake,
      press: this.press,
      counter: this.counter,
      counterGo: this.counterGo,
      sharp: this.sharp,
    };
  }
  load(m: BotMem) {
    Object.assign(this, m);
    this.goal = { ...m.goal };
    this.noise = m.noise.slice();
    this.hist = m.hist.slice() as Bot['hist'];
  }

  act(s: State, w: World): number {
    const me = s.players[this.slot];
    if (!me.alive || me.kiln >= 0 || me.tug) {
      this.edge = null;
      return 0;
    }
    if (this.favorT > 0) this.favorT--;
    if (this.p.policy === 'random-mask') return this.chaos();
    const navs = navsFor(w);
    if (--this.think <= 0) {
      this.think = Math.max(4, Math.round((this.skill.reactionMs / 16.7) * (0.7 + this.rng() * 0.6)));
      this.sharp = this.rng() < this.iq;
      this.decide(s, w, me);
      const n = this.skill.aimNoisePx;
      this.noise = [
        fp((this.rng() * 2 - 1) * n),
        fp((this.rng() * 2 - 1) * n * 0.5),
        fp((this.rng() * 2 - 1) * (n * 2 + 14)),
        fp((this.rng() * 2 - 1) * (n * 1.5 + 10)),
      ];
    }
    if (me.form === 'matriarch') this.feud(s, w, me);
    this.hist.push(
      s.players.map((q) => ({
        x: q.x,
        y: q.y,
        dive: q.dive,
        diveCd: q.diveCd,
        alive: q.alive,
        dvx: q.dvx,
        dvy: q.dvy,
      })),
    );
    if (this.hist.length > 40) this.hist.shift();
    // walkers ride the beetle home; an Ember rides while that's still its best plan, and hops off when it isn't
    if (me.riding) {
      // just boarded: the goal still says 'beetle' until the next think. Hopping off on it made every bot Ember
      // board and leave on the next tick, then wait out the remount time, over and over.
      if (this.goal.k === 'beetle') {
        this.goal = { k: 'ride', x: me.x, y: me.y, target: -1, score: this.goal.score };
      }
      return isWalker(me.form) || this.goal.k === 'ride' || me.prev & B.JUMP ? 0 : B.JUMP;
    }
    let m = isWalker(me.form)
      ? this.walkTo(s, w, me, navs)
      : me.form === 'matriarch'
        ? this.matriarchAct(s, w, me)
        : this.emberAct(s, w, me);
    if (isWalker(me.form) && this.goal.k === 'kiln' && me.carrying) m |= B.U;
    // boarding takes holding Down on the beetle (its zone: 80 px each side, 90 px tall); no jump meanwhile, or a walker on a branch would drop through it.
    // Holding Down a little before reaching it also keeps a floor mushroom beside it from throwing us over it.
    if (isWalker(me.form) && this.goal.k === 'beetle' && me.y > FLOOR - fp(90) && me.y <= FLOOR) {
      const adx = Math.abs(wdx(me.x, s.beetle.x));
      if (adx < fp(88)) m = (m & ~B.JUMP) | B.D;
      else if (adx < fp(190) && me.y === FLOOR) m |= B.D;
    }
    return m | this.maybePing(s, w, me);
  }

  /**
   * A teammate went down since last tick: hold a grudge against whoever did it (the nearest armed enemy we can see by
   * where they fell), for about 8-10 s. Vengeful Matriarchs drop what they were doing to go after them.
   */
  private feud(s: State, w: World, me: Player) {
    if (this.grudgeT > 0 && --this.grudgeT === 0) this.grudge = -1;
    const prev = this.hist[this.hist.length - 1];
    if (!prev) return;
    for (const c of s.players) {
      if (c.team !== me.team || c.slot === me.slot || c.alive || !prev[c.slot]?.alive) continue;
      const at = prev[c.slot];
      let by: Player | null = null,
        bd = fp(260);
      for (const q of s.players) {
        if (
          q.team === me.team ||
          !q.alive ||
          !(q.form === 'lance' || q.form === 'flare' || q.form === 'matriarch')
        )
          continue;
        if (!this.cheatVision && !visibleTo(s, w, me.team, q)) continue;
        const d = Math.abs(wdx(at.x, q.x)) + Math.abs(at.y - q.y);
        if (d < bd) {
          bd = d;
          by = q;
        }
      }
      if (by && this.rng() < 0.3 + this.p.vengeful * 0.7) {
        this.grudge = by.slot;
        this.grudgeT = 480 + Math.floor(this.p.vengeful * 120);
      }
    }
  }

  /**
   * How close enemy `q` is to scoring, as this bot reads it: about 0.3 for "busy with an objective", up to about 1.7 for
   * the moonstone that completes their constellation. A sharp bot (high iq) reads the lighting ring, the beetle's
   * distance to the gate and the hearth; a dull one only sees that something is going on.
   */
  private threatOf(s: State, w: World, me: Player, q: Player): number {
    if (q.team === me.team || !q.alive || q.form === 'matriarch') return 0;
    let base = 0,
      real = 0;
    const st = s.stones.find((x) => Math.abs(wdx(q.x, x.x)) < fp(40) && Math.abs(q.y - x.y) < fp(30));
    if (q.riding) {
      base = 0.5;
      real = 0.3 + 0.9 * progress(s, w)[q.team].procession;
    } else if (q.tug) base = real = 0.7;
    else if (st && st.owner !== q.team) {
      const f = st.progTeam === q.team ? st.prog / w.tun.stoneLight : 0;
      const theirs = s.stones.filter((x) => x.owner === q.team).length;
      base = 0.5;
      real = (0.35 + 0.65 * f) * (theirs === 2 ? 1.7 : 1) * (st.owner === me.team ? 1.2 : 1);
    } else if (q.carrying) {
      const h = w.hearths[q.team];
      const close = Math.abs(wdx(q.x, h.x)) + Math.abs(q.y - h.y) < fp(500);
      base = 0.3;
      real = close ? 0.2 + (0.8 * s.hearth[q.team]) / socketsFor(w, s.players, q.team) : 0.2;
    } else if (q.kiln >= 0) base = real = 0.25;
    return base * (1 - this.iq) + real * this.iq;
  }

  /**
   * How safely a Matriarch plays, 0 (pressing) to 1 (careful): careful on her last wicks or when snuff is the enemy's
   * closest race, pressing when she has more wicks left than her rival.
   */
  private mood(s: State, w: World, me: Player): { careful: number; ahead: boolean } {
    const mine = s.wicks[me.team],
      theirs = s.wicks[1 - me.team];
    const pr = progress(s, w)[1 - me.team];
    const snuffClosest = pr.snuff >= 0.5 && pr.snuff >= Math.max(pr.harvest, pr.procession, pr.constellation);
    const low = mine <= 1 ? 1 : mine <= 2 ? 0.8 : mine <= 3 ? 0.4 : 0;
    return {
      careful: Math.min(1, Math.max(low, snuffClosest ? 0.6 : 0) * (0.3 + this.p.caution)),
      ahead: mine > theirs,
    };
  }

  /**
   * Call the Matriarch over when she would help: an armed enemy closing on us while we carry a seed or hold a
   * moonstone, or we bring a seed to a kiln our team doesn't own (she flips it by touch). Team players ping more.
   */
  private maybePing(s: State, w: World, me: Player): number {
    if (this.pingCd > 0) {
      this.pingCd--;
      return 0;
    }
    if (me.form === 'matriarch' || me.ping > 0) return 0;
    const q = s.players.find((x) => x.team === me.team && x.form === 'matriarch');
    if (!q || !q.alive || Math.abs(wdx(me.x, q.x)) + Math.abs(me.y - q.y) < fp(350)) return 0;
    const near = (x: Player | { x: number; y: number }, r: number) =>
      Math.abs(wdx(me.x, x.x)) < fp(r) && Math.abs(me.y - x.y) < fp(r);
    const onStone = s.stones.some((st) => near(st, 40));
    const threat = s.players.some(
      (x) =>
        x.team !== me.team &&
        x.alive &&
        (x.form === 'lance' || x.form === 'flare' || x.form === 'matriarch') &&
        near(x, 380) &&
        (this.cheatVision || visibleTo(s, w, me.team, x)),
    );
    const kilnNeed =
      me.carrying && !s.kilns.some((k) => k.owner === me.team) && s.kilns.some((k) => near(k, 120));
    if (!((threat && (me.carrying || onStone)) || kilnNeed)) {
      this.pingCd = 15;
      return 0;
    }
    if (this.rng() > 0.25 + this.p.teamwork * 0.6) {
      this.pingCd = 120;
      return 0;
    }
    this.pingCd = 600;
    return B.PING;
  }

  private chaos(): number {
    if (this.rng() < 0.15) this.goal.score = Math.floor(this.rng() * 64);
    return this.goal.score | 0;
  }

  // ---------------------------------------------------------------- decision
  private weights(s: State, w: World, me: Player): Obj {
    const o = { ...this.p.objectives };
    const pr = progress(s, w);
    const ours = pr[me.team];
    const theirs = pr[1 - me.team];
    if (this.p.adaptive) {
      for (const k of Object.keys(o) as (keyof Obj)[])
        o[k] = o[k] * (0.4 + 1.8 * Math.max(ours[k], theirs[k]));
    }
    // Urgency, for every firefly (not only the adaptive ones): a race the enemy is about to win, or one we are about
    // to close out, pulls even a specialist onto it. A forager used to keep foraging while the enemy beetle walked
    // into its gate. Sharper bots notice sooner (iq).
    if (me.form !== 'matriarch') {
      for (const k of Object.keys(o) as (keyof Obj)[]) {
        const close = Math.max(ours[k] - 0.7, theirs[k] - 0.55, 0);
        o[k] += this.iq * close * 2.5;
      }
    }
    return o;
  }

  private decide(s: State, w: World, me: Player) {
    const opts: Goal[] = [];
    const W = this.weights(s, w, me);
    const enemyTeam = 1 - me.team;
    const dist = (x: number, y: number) => (Math.abs(wdx(me.x, x)) + Math.abs(me.y - y)) / FP;
    const near = (d: number) => 1 / (1 + d / 700);
    const vis = (q: Player) => this.cheatVision || visibleTo(s, w, me.team, q);
    const enemies = s.players.filter((q) => q.team === enemyTeam && q.alive && vis(q)); // includes fireflies upgrading in a kiln: they sit still and can be hit
    const threat: number[] = [];
    for (const q of enemies) threat[q.slot] = this.threatOf(s, w, me, q);
    const ownKilns = s.kilns.map((k, i) => ({ k, i })).filter(({ k }) => k.owner === me.team);
    const enemyStones = s.stones.filter((x) => x.owner === enemyTeam).length;
    const rider = s.beetle.rider >= 0 ? s.players[s.beetle.rider] : null;
    // constellation alarm: 3 = they hold all three and the clock is running, 2.5 = they are lighting the third
    const lightingThird =
      enemyStones === 2 &&
      s.stones.some((st) => st.owner !== enemyTeam && st.progTeam === enemyTeam && st.prog > 0);
    const danger = s.cTeam === enemyTeam ? 3 : lightingThird ? 2.5 : 0;
    const holding = s.cTeam === me.team;
    const queen = me.form === 'matriarch';
    const { careful, ahead } = queen ? this.mood(s, w, me) : { careful: 0, ahead: false };
    // teammates worth guarding: carrying a seed, holding a moonstone, or sitting in a kiln (they can't move)
    const precious = s.players.filter(
      (c) =>
        c.team === me.team &&
        c.slot !== me.slot &&
        c.alive &&
        c.form !== 'matriarch' &&
        (c.carrying ||
          c.kiln >= 0 ||
          s.stones.some((st) => Math.abs(wdx(c.x, st.x)) < fp(40) && Math.abs(c.y - st.y) < fp(30))),
    );
    const hot = (st: State['stones'][number]) =>
      st.owner === enemyTeam || (lightingThird && st.progTeam === enemyTeam);
    const stoneRush = (mul = 1) =>
      s.stones.forEach((st, i) => {
        // one of ours that they are flipping is worth stepping back onto: standing on it stalls them
        // (a bigger pull toward contested stones lost games: it ties up one of ours for one of theirs)
        if (st.owner === me.team && !(st.progTeam === enemyTeam && st.prog > 0)) return;
        const urgent = danger > 0 && hot(st);
        const holders = s.players.filter(
          (q) =>
            q.team === me.team &&
            q.alive &&
            q.form !== 'matriarch' &&
            q.slot !== me.slot &&
            Math.abs(wdx(q.x, st.x)) < fp(40) &&
            Math.abs(q.y - st.y) < fp(20),
        ).length;
        if (holders > (urgent ? 1 : 0)) return;
        const d = dist(st.x, st.y);
        const score = urgent
          ? ((0.8 + danger * 0.9) * (0.6 + W.constellation * 0.4)) / (1 + d / 2200)
          : (0.2 + W.constellation) * (1 + (enemyStones >= 2 ? 1.2 : 0)) * 1.1 * near(d);
        opts.push({ k: 'stone', x: st.x, y: st.y, target: i, score: score * mul });
      });

    if (isWalker(me.form)) {
      if (me.riding) {
        opts.push({ k: 'ride', x: me.x, y: me.y, target: -1, score: 9 });
      } else if (me.carrying) {
        const h = w.hearths[me.team];
        opts.push({
          k: 'deposit',
          x: h.x,
          y: h.y,
          target: -1,
          score:
            (0.5 + this.p.greed) * (0.6 + W.harvest) * (1 + s.hearth[me.team] / 12) * near(dist(h.x, h.y)),
        });
        // a team with no Ember has nothing to answer the enemy Matriarch with, so arming up is worth more than a socket
        const armed = (t: number) =>
          s.players.filter((q) => q.team === t && q.alive && (q.form === 'lance' || q.form === 'flare'))
            .length;
        const ours = armed(me.team),
          theirs = enemies.filter((q) => q.form === 'lance' || q.form === 'flare').length;
        // ...unless we are the team's only firefly: then every seed spent arming is a seed no one deposits
        const crew = s.players.filter((q) => q.team === me.team && q.role !== 'matriarch').length;
        // the enemy closing in on a hearth or on our Matriarch is only stopped by fighting: arm up to hunt carriers
        // and guard her (a Glimmer cannot touch either race)
        const enemy = progress(s, w)[enemyTeam];
        const fightBack = 1 + this.iq * Math.max(0, Math.max(enemy.harvest, enemy.snuff) - 0.55) * 2;
        const arm =
          (ours === 0 ? 1.8 : ours < theirs ? 1.4 : ours >= 2 ? 0.6 : 1) * (crew < 2 ? 0.55 : 1) * fightBack;
        for (const { k, i } of ownKilns) {
          if (k.type === 'gossamer' && me.swift) continue;
          // speed is the runner's upgrade: it pays back in faster seed trips, so the greedy want it most, early
          // (worth about a deposit at the start; the deposit pulls ahead as the hearth fills)
          const v =
            k.type === 'gossamer'
              ? (0.5 + this.p.greed) *
                (0.6 + W.harvest) *
                1.15 *
                (s.hearth[me.team] < socketsFor(w, s.players, me.team) * 0.6 ? 1 : 0.3)
              : (1 - this.p.greed * 0.7) * (0.4 + this.p.aggression) * 1.2 * arm;
          opts.push({ k: 'kiln', x: k.x, y: k.y, target: i, score: v * near(dist(k.x, k.y)) });
        }
        // a carrier may ride too: worth it when the beetle is free or an enemy is riding it home
        if (!rider || rider.team === enemyTeam)
          opts.push({
            k: 'beetle',
            x: s.beetle.x,
            y: FLOOR,
            target: -1,
            score:
              0.5 *
              (0.2 + W.procession) *
              (0.5 + this.p.risk * 0.5) *
              (rider ? 1.6 : 1) *
              near(dist(s.beetle.x, FLOOR)),
          });
        if (danger >= 2.5) stoneRush(); // a seed can wait; their constellation can't
      } else {
        for (const pod of s.pods)
          if (pod.seeds > 0)
            opts.push({
              k: 'seed',
              x: pod.x,
              y: pod.y,
              target: -1,
              score: (0.4 + this.p.greed) * (0.5 + W.harvest) * near(dist(pod.x, pod.y)),
            });
        for (const sd of s.loose)
          opts.push({
            k: 'seed',
            x: sd.x,
            y: sd.y,
            target: -1,
            score: (0.5 + this.p.greed) * (0.5 + W.harvest) * near(dist(sd.x, sd.y)),
          });
        const urgency = rider && rider.team === enemyTeam ? 1.6 : rider ? 0.2 : 1;
        opts.push({
          k: 'beetle',
          x: s.beetle.x,
          y: FLOOR,
          target: -1,
          score:
            (0.2 + W.procession) * (0.5 + this.p.risk * 0.5) * urgency * 1.3 * near(dist(s.beetle.x, FLOOR)),
        });
        stoneRush();
      }
      // flee armed threats
      if (!me.riding) {
        const threat = enemies.find(
          (q) =>
            (q.form === 'lance' || q.form === 'flare' || q.form === 'matriarch') &&
            Math.abs(wdx(me.x, q.x)) < fp(110) &&
            Math.abs(me.y - q.y) < fp(90),
        );
        // on a moonstone, only a real threat moves us off it: a Matriarch who can dive right now, or an Ember on top of us
        // (leaving at every armed shape in range handed the stone over; the ping has already called for help)
        const onStone = s.stones.some(
          (st) => Math.abs(wdx(me.x, st.x)) < fp(40) && Math.abs(me.y - st.y) < fp(30),
        );
        const real =
          threat &&
          (!onStone ||
            (threat.form === 'matriarch'
              ? threat.dive === 0 && threat.diveCd <= this.lag
              : Math.abs(wdx(me.x, threat.x)) < fp(100) && Math.abs(me.y - threat.y) < fp(70)));
        if (real && this.rng() > this.p.risk + (danger >= 2.5 ? 0.45 : 0))
          opts.push({
            k: 'flee',
            x: me.x - Math.sign(wdx(me.x, threat.x) || 1) * fp(200),
            y: me.y,
            target: threat.slot,
            score: 2,
          });
      }
    } else {
      // armed: Ember or Matriarch
      if (me.form !== 'matriarch') {
        // Embers also gather: a seed buys speed or another weapon at a kiln, or goes home to the hearth
        if (me.carrying) {
          const h = w.hearths[me.team];
          opts.push({
            k: 'deposit',
            x: h.x,
            y: h.y,
            target: -1,
            score:
              (0.5 + this.p.greed) * (0.6 + W.harvest) * (1 + s.hearth[me.team] / 12) * near(dist(h.x, h.y)),
          });
          for (const { k, i } of ownKilns) {
            if (k.type === 'gossamer' ? me.swift : k.type === me.form) continue;
            const v = k.type === 'gossamer' ? 0.7 * (1 - this.p.greed) : 0.25 * this.p.aggression;
            opts.push({ k: 'kiln', x: k.x, y: k.y, target: i, score: v * near(dist(k.x, k.y)) });
          }
        } else {
          const want = (0.15 + this.p.greed * 0.6) * (0.4 + W.harvest) * (me.swift ? 0.6 : 1);
          for (const pod of s.pods)
            if (pod.seeds > 0)
              opts.push({
                k: 'seed',
                x: pod.x,
                y: pod.y,
                target: -1,
                score: want * near(dist(pod.x, pod.y)),
              });
          for (const sd of s.loose)
            opts.push({
              k: 'seed',
              x: sd.x,
              y: sd.y,
              target: -1,
              score: want * 1.2 * near(dist(sd.x, sd.y)),
            });
        }
        // Embers light moonstones too: less keen than Glimmers in a calm game, just as keen when the race is on
        if (!me.carrying || danger >= 2.5) stoneRush(danger >= 2.5 ? 1 : 0.6);
        if (me.riding)
          opts.push({ k: 'ride', x: me.x, y: me.y, target: -1, score: (0.6 + W.procession) * 1.5 });
        else if (!rider || rider.team === enemyTeam)
          opts.push({
            k: 'beetle',
            x: s.beetle.x,
            y: FLOOR,
            target: -1,
            score:
              (0.1 + W.procession) *
              0.6 *
              (0.5 + this.p.risk * 0.5) *
              (rider ? 1.6 : 1) *
              near(dist(s.beetle.x, FLOOR)),
          });
      }
      // a carrying Ember still fights, but mostly takes the fights that come to it on the way home
      for (const q of enemies) {
        let v = 0.25 * this.p.aggression;
        if (q.riding) v = 1.8 * (0.3 + W.procession);
        else if (q.carrying) v = 1.1 * (0.3 + W.harvest);
        else if (
          q.form !== 'matriarch' &&
          s.stones.some((st) => Math.abs(wdx(q.x, st.x)) < fp(40) && Math.abs(q.y - st.y) < fp(30))
        )
          v = 1.5 * (0.3 + W.constellation) + danger * 0.8;
        else if (
          holding &&
          q.form !== 'matriarch' &&
          s.stones.some((st) => Math.abs(wdx(q.x, st.x)) < fp(200) && Math.abs(q.y - st.y) < fp(120))
        )
          v = 2.6; // defend our constellation
        else if (
          danger >= 2.5 &&
          s.stones.some(
            (st) => hot(st) && Math.abs(wdx(q.x, st.x)) < fp(160) && Math.abs(q.y - st.y) < fp(120),
          )
        )
          v = 1 + danger * 0.5; // guards near their stones
        else if (q.tug) v = 1.4;
        else if (q.form === 'matriarch')
          v =
            (0.2 + W.snuff) *
            (0.3 + this.p.aggression) *
            (me.form === 'matriarch' ? 0.8 : 0.45) *
            (0.4 + this.p.risk) *
            (this.bored > 0 && this.boredOf === q.slot ? 0.05 : 1);
        else if (q.form === 'lance' || q.form === 'flare') v = 0.5 * this.p.aggression;
        // whoever is about to score is worth stopping, the closer they are the more
        const th = threat[q.slot] ?? 0;
        v = Math.max(v, th * (queen ? 2.4 : 1.6));
        // answering a ping means dealing with whoever threatens the caller
        if (
          me.form === 'matriarch' &&
          s.players.some(
            (c) =>
              c.team === me.team &&
              c.ping > 0 &&
              Math.abs(wdx(c.x, q.x)) < fp(260) &&
              Math.abs(c.y - q.y) < fp(260),
          )
        )
          v = Math.max(v, 3);
        // escort without being asked: an armed enemy closing on teammates who are busy with something precious, the more
        // of them it threatens the better (the Matriarch reads the whole field; an Ember helps the ones near it)
        if (q.form === 'lance' || q.form === 'flare' || q.form === 'matriarch') {
          const n = precious.filter(
            (c) => Math.abs(wdx(c.x, q.x)) < fp(300) && Math.abs(c.y - q.y) < fp(220),
          ).length;
          // (the rival Matriarch is not a fight to pick for someone else: she wins it unless we're the one she isn't watching)
          if (n && !(queen && q.form === 'matriarch'))
            v = Math.max(
              v,
              (queen ? 0.9 : 0.5) *
                (0.4 + this.p.teamwork) *
                (1 + 0.5 * (n - 1)) *
                // a flare shoots back at range: a Matriarch takes that fight on her own terms, and not on her last wicks
                (queen ? (q.form === 'flare' ? 0.6 : 1) * (1 - 0.7 * careful) : 1),
            );
        }
        if (queen) {
          // revenge: whoever just took out a teammate
          if (this.grudgeT > 0 && this.grudge === q.slot)
            if (q.form !== 'matriarch') v = Math.max(v, 0.8 + 1.6 * this.p.vengeful);
          // her own wicks: careful when low (or when snuff is their best race), pressing when she has more than her rival
          if (q.form === 'matriarch') v *= (1 - 0.8 * careful) * (ahead ? 1.2 : 1);
          // armed or guarded: an Ember (the target or one beside it) fights back, so diving in there costs her a wick as often as not
          else if (
            q.form === 'lance' ||
            q.form === 'flare' ||
            enemies.some(
              (e) =>
                e.slot !== q.slot &&
                (e.form === 'lance' || e.form === 'flare') &&
                Math.abs(wdx(e.x, q.x)) < fp(220) &&
                Math.abs(e.y - q.y) < fp(160),
            )
          )
            v *= (0.55 + 0.35 * Math.min(1, th)) * (1 - 0.5 * careful);
        }
        if (me.carrying && me.form !== 'matriarch') v *= dist(q.x, q.y) < 220 ? 0.8 : 0.3;
        opts.push({ k: 'hunt', x: q.x, y: q.y, target: q.slot, score: v * near(dist(q.x, q.y)) });
      }
      if (me.form === 'matriarch') {
        // teammates pinged: go to one, the nearest and neediest first (a carrier or a moonstone holder in trouble)
        for (const c of s.players) {
          if (c.team !== me.team || c.ping <= 0 || !c.alive) continue;
          const needy =
            c.carrying ||
            c.riding ||
            s.stones.some((st) => Math.abs(wdx(c.x, st.x)) < fp(40) && Math.abs(c.y - st.y) < fp(30))
              ? 1.3
              : 1;
          const score =
            ((1.2 + this.p.teamwork) * 1.6 * needy * (danger >= 2.5 ? 0.5 : 1) * (1 + 0.3 * careful)) /
            (1 + dist(c.x, c.y) / 1400);
          // waiting by a kiln we don't own: they most likely want it lit, so go and touch the kiln (which also brings
          // her to them). Anyone threatening them still draws her through the hunt scores above.
          const ki = s.kilns.findIndex(
            (k) => k.owner !== me.team && Math.abs(wdx(c.x, k.x)) < fp(150) && Math.abs(c.y - k.y) < fp(110),
          );
          if (ki >= 0) {
            this.favor = ki;
            this.favorT = 360;
            opts.push({ k: 'claim', x: s.kilns[ki].x, y: s.kilns[ki].y, target: ki, score: score * 1.15 });
          } else opts.push({ k: 'answer', x: c.x, y: c.y, target: c.slot, score });
        }
        // the ping ended when she got close, but the kiln they waited at is still not ours: finish the job
        if (this.favorT > 0 && this.favor >= 0 && s.kilns[this.favor].owner !== me.team) {
          const k = s.kilns[this.favor];
          opts.push({
            k: 'claim',
            x: k.x,
            y: k.y,
            target: this.favor,
            score: ((1.2 + this.p.teamwork) * 1.6 * (danger >= 2.5 ? 0.5 : 1)) / (1 + dist(k.x, k.y) / 1400),
          });
        } else this.favor = -1;
        // Kilns. A claim only pays when someone uses the kiln, so she flips one when a teammate with a seed is near it
        // (or it is right beside her, a free touch), and denies one when an enemy carrier is closing on it. Flipping
        // every kiln in reach had two bot Matriarchs trading the same kilns all match (2v2: ~50 claims, ~3 upgrades).
        // Hysteresis: a claim she has started stays worth finishing out to a wider radius than it takes to start one.
        const owned = ownKilns.length;
        const mdist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
          (Math.abs(wdx(a.x, b.x)) + Math.abs(a.y - b.y)) / FP;
        const mates = s.players.filter((c) => c.team === me.team && c.alive && c.form !== 'matriarch');
        const wants = (c: Player, k: State['kilns'][number]) =>
          k.type === 'gossamer' ? !c.swift : k.type !== c.form;
        // on our half of the map (the centre kiln is nobody's): each Matriarch keeps her own side, so they stop trading
        const homeSide = (k: { x: number }) =>
          Math.abs(wdx(k.x, w.hearths[me.team].x)) + fp(40) < Math.abs(wdx(k.x, w.hearths[enemyTeam].x));
        s.kilns.forEach((k, i) => {
          if (k.owner === me.team) return;
          const on = this.goal.k === 'claim' && this.goal.target === i;
          const R = on ? 560 : 380;
          const d = dist(k.x, k.y);
          let v = 0;
          if (mates.some((c) => c.carrying && wants(c, k) && mdist(c, k) < R))
            v = 0.9; // a teammate can use it now
          else if (
            k.owner === enemyTeam &&
            enemies.some((c) => c.carrying && c.form !== 'matriarch' && mdist(c, k) < R * 0.8)
          )
            v = 0.55; // deny it
          else if (homeSide(k))
            v = 0.45; // keep the kilns on our own half lit, so our carriers can always arm up there
          else if (owned === 0 && mates.some((c) => c.carrying))
            v = 0.3; // the team has nowhere to arm up at all
          else if (d < (on ? 240 : 140)) v = 0.2; // on the way
          if (v > 0)
            opts.push({
              k: 'claim',
              x: k.x,
              y: k.y,
              target: i,
              score: v * (0.5 + this.p.teamwork * 0.5) * near(d),
            });
        });
        // nothing pressing: hang over a teammate carrying a seed home (the usual target), not over a kiln
        if (!rider || rider.team !== me.team)
          for (const c of mates)
            if (c.carrying)
              opts.push({
                k: 'idle',
                x: c.x,
                y: c.y - fp(140),
                target: -1,
                score: 0.3 * (0.5 + this.p.teamwork) * near(dist(c.x, c.y)),
              });
        // a teammate bringing a seed and no weapon kiln of ours: light the one nearest them before they get there
        if (!ownKilns.some(({ k }) => k.type !== 'gossamer'))
          for (const c of s.players) {
            if (c.team !== me.team || !c.alive || !c.carrying || c.form === 'matriarch' || c.ping > 0)
              continue;
            let ki = -1,
              kd = Infinity;
            s.kilns.forEach((k, i) => {
              if (k.owner !== me.team && k.type !== 'gossamer') {
                const d = Math.abs(wdx(c.x, k.x)) + Math.abs(c.y - k.y);
                if (d < kd) {
                  kd = d;
                  ki = i;
                }
              }
            });
            if (ki >= 0)
              opts.push({
                k: 'claim',
                x: s.kilns[ki].x,
                y: s.kilns[ki].y,
                target: ki,
                score:
                  ((0.5 + this.p.teamwork * 0.6) * (1 + 0.3 * careful)) /
                  (1 + dist(s.kilns[ki].x, s.kilns[ki].y) / 1400),
              });
          }
        // constellation alarm: clear the way over the nearest stone they hold
        if (danger >= 2.5)
          for (const st of s.stones)
            if (hot(st))
              opts.push({
                k: 'idle',
                x: st.x,
                y: st.y - fp(120),
                target: -1,
                score: (0.5 * danger) / (1 + dist(st.x, st.y) / 2200),
              });
        // escort: hover over own rider
        if (rider && rider.team === me.team)
          opts.push({
            k: 'idle',
            x: rider.x,
            y: rider.y - fp(140),
            target: -1,
            score: 0.35 * this.p.teamwork,
          });
      }
    }
    if (!opts.length) opts.push({ k: 'idle', x: me.x, y: me.y, target: -1, score: 0 });
    for (const o of opts) o.score *= 0.85 + this.rng() * 0.3;
    opts.sort((a, b) => b.score - a.score);
    const best = opts[0];
    const cur = opts.find(
      (o) => o.k === this.goal.k && o.target === this.goal.target && Math.abs(wdx(o.x, this.goal.x)) < fp(80),
    );
    const keep = cur && best !== cur && best.score < cur.score * (1 + this.p.focus * 0.6);
    const next = keep ? cur : best;
    if (next.k !== this.goal.k || next.target !== this.goal.target) this.edge = null;
    this.goal = next;
    // Is the goal worth a wick? What rides on it (the target's threat, or the worst threat to a teammate who called)
    // against what a wick is worth to her now (careful), all as she reads it: a dull Matriarch misjudges the stake both
    // ways, and only a sharp one sees that on her last wick a lost duel is the whole match.
    this.stake =
      next.k === 'hunt'
        ? (threat[next.target] ?? 0)
        : next.k === 'answer'
          ? Math.max(
              0.5,
              ...enemies
                .filter(
                  (q) =>
                    Math.abs(wdx(q.x, s.players[next.target].x)) < fp(260) &&
                    Math.abs(q.y - s.players[next.target].y) < fp(260),
                )
                .map((q) => threat[q.slot] ?? 0),
            )
          : 0;
    if (queen) {
      const read = this.stake + (this.rng() * 2 - 1) * 0.5 * (1 - this.iq);
      const nerve = 0.7 + 0.3 * this.p.risk + 0.3 * this.iq;
      const bar = 0.7 + 0.8 * careful - (ahead ? 0.1 : 0) + (s.wicks[me.team] <= 1 ? 0.5 * this.iq : 0);
      this.press = this.stake > 0 && read * nerve > bar;
    } else this.press = false;
    this.intent = `${next.k}${next.target >= 0 ? ':' + next.target : ''}`;
  }

  // ---------------------------------------------------------------- walkers (graph navigation)
  private walkTo(s: State, w: World, me: Player, navs: Navs): number {
    const g = this.goal;
    if (g.k === 'hunt' && g.target >= 0) {
      const q = s.players[g.target];
      g.x = q.x;
      g.y = q.y;
    }
    if (g.k === 'beetle') g.x = s.beetle.x;
    const nav = me.form === 'gossamer' ? navs.gossamer : me.carrying ? navs.carry : navs.glimmer;
    if (this.edgeNav !== nav) {
      this.edge = null;
      this.edgeNav = nav;
    }
    // stuck detection: only while we were trying to walk
    if (me.prev & (B.L | B.R) && Math.abs(me.x - this.lastX) < fp(0.5) && me.onGround) this.stuck++;
    else this.stuck = 0;
    this.lastX = me.x;
    if (this.stuck > 50) {
      this.stuck = 0;
      this.edge = null;
      return B.JUMP | (this.rng() < 0.5 ? B.L : B.R);
    }

    if (this.edge) {
      const e = this.edge;
      if (e.act.kind === 'walk') {
        if (me.onGround) {
          const cur = nodeNear(nav, me.x, me.y, g.x);
          if (cur >= 0 && cur !== this.from) this.edge = null;
          else return actMask(e.act, 0);
        } else return actMask(e.act, 0);
      } else {
        if (!this.aligned) {
          const dx = wdx(me.x, nav.nodes[this.from].x);
          const tol = (me.form === 'gossamer' ? w.tun.sRun : w.tun.gRun) / 2 + FP;
          if (!me.onGround) {
            this.edge = null;
            return 0;
          }
          // take off from here if the same move still lands on the right platform; only walk back when it wouldn't
          if (
            Math.abs(dx) > tol &&
            !(me.prev & B.JUMP) &&
            simulateFrom(w, nav, me.x, me.y, e.act)?.to === e.to
          ) {
            this.aligned = true;
            this.k = 0;
          } else if (Math.abs(dx) > tol) return dx > 0 ? B.R : B.L;
          if (!this.aligned) {
            if (me.prev & B.JUMP) return 0;
            this.aligned = true;
            this.k = 0;
          }
        }
        if (this.k >= 2 && me.onGround) this.edge = null;
        else {
          const mk = actMask(e.act, this.k++);
          if (this.k > 360) this.edge = null;
          return mk;
        }
      }
    }
    if (!me.onGround) return me.form === 'gossamer' && me.vy > 0 ? B.JUMP : 0;
    const cur = nodeNear(nav, me.x, me.y, g.x);
    const goalNode = nodeFor(nav, g.x, g.y, me.x);
    if (cur < 0 || cur === goalNode) {
      const dx = wdx(me.x, g.x);
      // no nav node here (e.g. the floor under a low branch, which has no jump room) and the goal is straight
      // overhead: walking at it goes nowhere, so keep walking the way we face until we are back on the graph
      if (cur < 0 && Math.abs(dx) <= fp(4)) return me.facing < 0 ? B.L : B.R;
      return Math.abs(dx) > fp(4) ? (dx > 0 ? B.R : B.L) : 0;
    }
    const gdx = wdx(me.x, g.x);
    const r = route(nav, cur, goalNode, gdx < 0 || (gdx === 0 && me.facing < 0));
    if (!r.edge) {
      const dx = wdx(me.x, g.x);
      return dx > 0 ? B.R : B.L;
    }
    this.edge = r.edge;
    this.from = cur;
    this.k = 0;
    this.aligned = r.edge.act.kind === 'walk';
    return this.walkTo(s, w, me, navs);
  }

  // ---------------------------------------------------------------- flyers
  private fly(w: World, me: Player, tx: number, ty: number): number {
    const [hw, h] = dims(me.form);
    // follow the flight grid around stone and under-branch ceilings; straight in once close
    const wp = flyWaypoint(w, me.x, me.y - (h >> 1), tx, ty - (h >> 1), hw, h >> 1, me.facing);
    if (wp) {
      tx = wp.x;
      ty = wp.y + (h >> 1);
    }
    const dx = wdx(me.x, tx),
      dy = wdy(w.map, me.y, ty);
    let m = 0;
    if (dx > fp(3)) m |= B.R;
    else if (dx < -fp(3)) m |= B.L;
    const c0 = fdiv(me.x - hw, TILE),
      c1 = fdiv(me.x + hw - 1, TILE);
    if (wp) {
      // On the path. Its next cell is a straight flight away, but the body is wide: when the waypoint is above and
      // our head is under a lip (stone, or a branch's underside) we slide out sideways before climbing, instead of
      // flapping into it. That bump-and-retry was what kept flyers pinned under Hollow Oak's trunk.
      // (a branch is a slab along the top of its tile: the head is under its lip when the pixel above it is in the slab)
      const headRow = fdiv(me.y - h - 1, TILE),
        above = me.y - h - 1 - headRow * TILE;
      const lip = (c: number) => {
        const t = tileAt(w.map, c, headRow);
        return isSolid(t) || (t === '=' && above < BRANCH);
      };
      const underLip = dy < -fp(4) && (lip(c0) || lip(c1)) && Math.abs(dx) > fp(3);
      if (
        !underLip &&
        (dy < -fp(8) || (me.vy > fp(1.5) && dy < fp(6))) &&
        !(me.prev & B.JUMP) &&
        me.vy > -fp(1.5)
      )
        m |= B.JUMP;
      if (underLip && me.vy > fp(1.5) && !(me.prev & B.JUMP)) m |= B.JUMP; // hover while sliding out
      if (dy > fp(10)) m |= B.D;
      if (dy > fp(50) && me.onGround && onPlatform(w, me, hw)) m |= B.D | (me.prev & B.JUMP ? 0 : B.JUMP);
      // Going sideways under the foot of a wall (Hollow Oak's twin walls end a row above the floor lane): when the
      // column ahead is stone at head height but open at our feet, sink instead of flapping, or the hover bob keeps
      // knocking the head into the wall's bottom corner.
      if (Math.abs(dx) > fp(3) && Math.abs(dy) < fp(30)) {
        const ahead = fdiv(me.x + (dx > 0 ? hw + fp(3) : -hw - fp(3)), TILE);
        const stone = (y: number) => isSolid(tileAt(w.map, ahead, fdiv(y, TILE)));
        // within a hover bob (~16 px) of the lip: no flap until we are past it
        if (stone(me.y - h - fp(16)) && !stone(me.y - 1)) m = (m & ~B.JUMP) | (stone(me.y - h) ? B.D : 0);
      }
      return m;
    }
    // close to the target (or no path): fly straight at it
    // hold altitude at the target's height (flapping earlier left flyers bobbing 30-80 px above it)
    if ((dy < -fp(8) || (me.vy > fp(1.5) && dy < fp(6))) && !(me.prev & B.JUMP) && me.vy > -fp(1.5))
      m |= B.JUMP;
    if (dy > fp(16)) m |= B.D;
    // get below a platform we stand on
    if (dy > fp(50) && me.onGround) {
      if (onPlatform(w, me, hw)) m |= B.D | (me.prev & B.JUMP ? 0 : B.JUMP);
      else if (Math.abs(dx) < fp(40)) m |= me.facing > 0 ? B.R : B.L;
    }
    return m;
  }

  private emberAct(s: State, w: World, me: Player): number {
    const g = this.goal;
    const close = (x: number, y: number) => Math.abs(wdx(me.x, x)) < fp(24) && Math.abs(me.y - y) < fp(40);
    let m: number;
    const hover = B.L | B.R;
    if (g.k === 'seed') m = this.fly(w, me, g.x, g.y - fp(10));
    else if (g.k === 'deposit') {
      // an Ember deposits only after hovering still in the hearth mouth: once inside, stop steering sideways
      m = this.fly(w, me, g.x, g.y - fp(10));
      const inMouth = Math.abs(wdx(me.x, g.x)) < fp(90) && me.y > g.y - fp(170) && me.y <= g.y;
      if (inMouth) m &= ~hover;
    } else if (g.k === 'stone')
      m = this.fly(w, me, g.x, g.y - fp(4)); // hover low over it while it lights
    // an Ember enters a kiln by hovering still anywhere inside its zone (100 px tall; hovering bobs, so the whole
    // height counts): stop steering sideways once there
    else if (g.k === 'kiln') {
      m = this.fly(w, me, g.x, g.y - fp(20));
      if (Math.abs(wdx(me.x, g.x)) < fp(26) && me.y > g.y - fp(95) && me.y < g.y + fp(20)) m &= ~hover;
    } else if (g.k === 'beetle') {
      const x = s.beetle.x;
      m = close(x, FLOOR) ? B.D : this.fly(w, me, x, FLOOR - fp(10));
    } else if (g.k !== 'hunt' || g.target < 0) m = this.fly(w, me, w.hearths[me.team].x, fp(500));
    else {
      const q = s.players[g.target];
      // a target that slips into the dark is lost, as it is for a player: think again instead of tracking it unseen
      if (!q.alive || !(this.cheatVision || visibleTo(s, w, me.team, q))) {
        this.think = 0;
        return 0;
      }
      const dx = wdx(me.x, q.x),
        side = dx >= 0 ? 1 : -1;
      // lance: close in beside the target; flare: line up at range, horizontally by preference
      if (me.form === 'lance') m = this.fly(w, me, q.x - side * fp(30) + this.noise[0], q.y + this.noise[1]);
      else
        m = this.fly(
          w,
          me,
          (Math.abs(dx) < fp(160) ? q.x - side * fp(260) : q.x - side * fp(220)) + this.noise[0],
          q.y - fp(8) + this.noise[1],
        );
      return this.strike(s, w, me, q, m);
    }
    // Fight back. Whatever the errand (a stone, a seed, a kiln, the beetle), an enemy that wanders into our thrust or
    // firing line gets hit without changing goal: a firefly guarding a moonstone used to sit there and take it.
    if (!this.ready(me)) return m;
    const seen = this.hist[Math.max(0, this.hist.length - 1 - this.lag)];
    let best: Player | null = null,
      bd = Infinity;
    for (const q of s.players) {
      if (q.team === me.team || !q.alive || !seen?.[q.slot]?.alive) continue;
      if (!this.cheatVision && !visibleTo(s, w, me.team, q)) continue;
      const d = Math.abs(wdx(me.x, q.x)) + Math.abs(wdy(w.map, me.y, q.y));
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    // (a snap shot from a busy firefly: point blank for a lance, the nearer three quarters of a flare's range;
    // a Matriarch only once she's close: far off she is someone else's problem, close in she is about to dive on us
    const reach =
      me.form === 'lance' ? fp(140) : (w.tun.fSpeed * w.tun.fTtl * (best?.form === 'matriarch' ? 1 : 3)) / 4;
    return best && bd < reach ? this.strike(s, w, me, best, m) : m;
  }

  private ready(me: Player) {
    return !(me.prev & B.ACT) && (me.form === 'lance' ? me.cd === 0 : me.recharge === 0);
  }

  /** `m` with the attack swapped in when `q` (as seen a reaction-time ago, plus aim noise) sits on a line we can hit */
  private strike(s: State, w: World, me: Player, q: Player, m: number): number {
    if (!this.ready(me)) return m;
    const [, h] = dims(me.form),
      [qhw, qh] = dims(q.form);
    // attacks aim 8 ways: the held directions on the press tick pick the line
    const aimMask = (ax: number, ay: number) =>
      (ax > 0 ? B.R : ax < 0 ? B.L : 0) | (ay > 0 ? B.D : ay < 0 ? B.U : 0);
    const fire = (ax: number, ay: number) =>
      (m & ~(B.L | B.R | B.U | B.D | B.JUMP)) | aimMask(ax, ay) | B.ACT;
    // judge it like a player would: on where the target was a reaction-time ago, plus aim noise, so a dodging target
    // makes it whiff (testing the exact position never missed)
    const o = this.hist[Math.max(0, this.hist.length - 1 - this.lag)]?.[q.slot] ?? q;
    const ox = wrapX(o.x + this.noise[0]),
      oy = o.y + this.noise[1];
    const odx = wdx(me.x, ox),
      ody = wdy(w.map, me.y - (h >> 1), oy - (qh >> 1)),
      side = odx >= 0 ? 1 : -1; // centre to centre
    if (me.form === 'lance') {
      const ax = Math.abs(odx) > fp(10) ? side : 0,
        ay = Math.abs(ody) > fp(18) ? Math.sign(ody) : 0;
      const [lx, ly, lw, lh] = lanceBoxOf(w, me.form, me.x, me.y, ax || (ay ? 0 : me.facing), ay);
      return (w.map.wrapY ? boxHitY : boxHit)(lx, ly, lw, lh, ox, oy, qhw, qh) ? fire(ax, ay) : m;
    }
    // flare: take a horizontal, vertical or diagonal shot when one lines up
    const range = w.tun.fSpeed * w.tun.fTtl - fp(20),
      adx = Math.abs(odx),
      ady = Math.abs(ody),
      tol = fp(14);
    let ax = 0,
      ay = 0;
    if (ady < tol && adx < range) ax = side;
    else if (adx < tol && ady < range) ay = Math.sign(ody);
    else if (Math.abs(adx - ady) < tol * 1.5 && adx < range * 0.7071) {
      ax = side;
      ay = Math.sign(ody);
    }
    // branches and stone stop bolts: don't waste the recharge on cover
    const sp = ax && ay ? w.tun.fSpeedDiag : w.tun.fSpeed;
    return (ax || ay) && boltClear(w, me.x, me.y, ax, ay, Math.ceil((ax ? adx : ady) / sp))
      ? fire(ax, ay)
      : m;
  }

  private rival(s: State, me: Player): Player | null {
    const seen = this.hist[Math.max(0, this.hist.length - 1 - this.lag)];
    const r = s.players.find((q) => q.team !== me.team && q.form === 'matriarch');
    return r && seen?.[r.slot]?.alive && r.alive ? r : null;
  }
  /** she can start a dive right now (as last seen) */
  private rivalReady(o: { dive: number; diveCd: number }) {
    return o.dive === 0 && o.diveCd <= this.lag;
  }
  /** how far a ready rival reaches, plus room for her to drift in while we react */
  private zone(w: World) {
    return w.tun.mDive * w.tun.mDiveTicks + w.tun.mDiveReach + fp(40);
  }

  private matriarchAct(s: State, w: World, me: Player): number {
    const g = this.goal;
    if (this.redive > 0) this.redive--;
    if (me.dive > 0) {
      if (me.dive === w.tun.mDiveTicks) this.redive = this.lag * 3 + Math.floor(this.rng() * 60);
      return 0;
    }
    const seen = this.hist[Math.max(0, this.hist.length - 1 - this.lag)];
    const flapPulse = me.prev & B.JUMP ? 0 : B.JUMP;
    // a dodge, once chosen, is held for a while instead of being re-decided every frame
    if (this.calm > 0) this.calm--;
    if (this.bored > 0) this.bored--;
    const CEIL = fp(200);
    // The rival's dive is coming at us: dive straight back at her (head-on dives bounce apart; a Matriarch who isn't
    // diving just loses). It is a reflex, seen a reaction-time late, and a dull bot doesn't always think of it.
    if (me.diveCd === 0)
      for (const q of s.players) {
        if (q.team === me.team || q.form !== 'matriarch') continue;
        const o = seen?.[q.slot];
        if (!o?.alive || o.dive <= 0) {
          if (this.counter === q.slot) this.counter = -1;
          continue;
        }
        // seen a reaction-time late: if her dive is over by now, diving at where she was only spends ours for nothing
        if (o.dive - this.lag < 3) continue;
        const rx = wdx(o.x, me.x),
          ry = wdy(w.map, o.y, me.y); // from her to us
        if (o.dvx * rx + o.dvy * ry <= 0 || Math.abs(rx) > fp(200) || Math.abs(ry) > fp(200)) continue;
        if (this.counter !== q.slot) {
          this.counter = q.slot;
          this.counterGo = this.rng() < 0.15 + 0.85 * this.iq;
        }
        if (!this.counterGo) continue;
        const ax = Math.abs(rx) > fp(16) ? (rx > 0 ? B.L : B.R) : 0,
          ay = Math.abs(ry) > fp(16) ? (ry > 0 ? B.U : B.D) : 0;
        return ax | ay | (me.prev & B.ACT ? 0 : B.ACT);
      }
    if (this.dodge > 0) {
      this.dodge--;
      return (this.dodgeMask & ~B.JUMP) | (this.dodgeMask & B.JUMP ? flapPulse : 0);
    }
    const { careful } = this.mood(s, w, me);
    for (const q of s.players) {
      if (q.team === me.team || !q.alive) continue;
      const o = seen[q.slot];
      if (!o.alive) continue;
      const dx = Math.abs(wdx(me.x, o.x)),
        dy = me.y - o.y;
      const away = wdx(o.x, me.x) > 0 ? B.R : B.L;
      // a rival's dive lands unless you dive back at her: get out of her reach (only now and then, by temperament)
      // Embers attack along 8 lines: a flare is a threat when we sit on one of them within range
      const ady = Math.abs(dy),
        onLine = ady < fp(28) || dx < fp(28) || Math.abs(dx - ady) < fp(32);
      const lance = q.form === 'lance' && dx < fp(100) && ady < fp(40);
      const flareLine = ady < fp(28) ? 'h' : '';
      const flare = q.form === 'flare' && onLine && Math.max(dx, ady) < w.tun.fSpeed * w.tun.fTtl + fp(40);
      if ((lance || flare) && this.calm === 0) {
        // one roll per threat, then commit for a while: bold bots often stay and trade
        if (this.rng() < (0.2 + this.p.risk * 0.4) * (1 - careful)) {
          this.calm = this.lag * 3;
          continue;
        }
        this.calm = this.lag * 3;
        this.dodge = 10 + Math.floor(this.rng() * 12);
        // a flare line is dodged vertically: climb, or drop if already high
        this.dodgeMask = flare
          ? flareLine
            ? me.y < CEIL
              ? B.D
              : B.JUMP
            : away
          : me.y < CEIL
            ? away | B.D
            : B.JUMP | away;
        return this.dodgeMask & B.JUMP ? flapPulse | away : this.dodgeMask;
      }
    }
    // a rival Matriarch in reach who is not diving cannot block: strike her from any angle
    if (me.diveCd === 0)
      for (const q of s.players) {
        if (q.team === me.team || q.form !== 'matriarch' || !q.alive) continue;
        const o = seen[q.slot];
        if (!o.alive || o.dive > 0) continue;
        const pdx = wdx(me.x, o.x) + this.noise[2],
          pdy = o.y - me.y + this.noise[3],
          ax = Math.abs(pdx),
          ay = Math.abs(pdy);
        const reach = w.tun.mDive * w.tun.mDiveTicks,
          diag = w.tun.mDiveDiag * w.tun.mDiveTicks;
        const h = pdx >= 0 ? B.R : B.L,
          v = pdy >= 0 ? B.D : B.U,
          act = me.prev & B.ACT ? 0 : B.ACT;
        if (ax < fp(22) && ay < reach - fp(6)) return v | act;
        if (ay < fp(18) && ax < reach - fp(10)) return h | act;
        if (ax < diag && ay < diag && Math.abs(ax - ay) < fp(30)) return h | v | act;
      }
    // Spacing. A dive can't be dodged on reaction (it lands in about the time it takes to see it), and a Matriarch who
    // isn't diving straight back loses to it. So the rival is only dangerous while she can dive: stay out of her
    // reach then, and go in while she is diving at someone else or recovering.
    const rv = this.rival(s, me);
    if (rv) {
      const o = seen[rv.slot],
        D = this.zone(w);
      const rdx = wdx(o.x, me.x),
        rdy = me.y - o.y;
      const chasingHer = g.k === 'hunt' && g.target === rv.slot;
      // with her own dive spent she has no answer to the rival's, so even a goal worth the risk waits it out
      const armed = me.diveCd <= this.lag;
      // Two Matriarchs keeping out of each other's reach can lock up at its edge (each step in is a step back out),
      // so after about 2 s of being held off she commits to her goal for a while and takes the risk.
      if (this.commit > 0) this.commit--;
      // (unless what she is after is worth the risk: then she goes in, ready to dive back if the rival comes)
      const inZone =
        this.rivalReady(o) &&
        Math.abs(rdx) < D &&
        Math.abs(rdy) < D &&
        !(chasingHer && this.p.risk >= 0.95) &&
        !(this.press && armed);
      if (inZone && this.commit === 0 && ++this.held > 120 + 180 * careful) {
        this.held = 0;
        this.commit = 90;
      } else if (!inZone && this.held > 0 && s.tick % 4 === 0) this.held--;
      if (inZone && this.commit === 0) {
        const ax = rdx >= 0 ? 1 : -1;
        return this.fly(
          w,
          me,
          me.x + ax * fp(240),
          Math.min(FLOOR - fp(80), Math.max(fp(140), me.y + (rdy >= 0 ? fp(40) : -fp(80)))),
        );
      }
    }
    if (g.k === 'answer') {
      const c = s.players[g.target];
      return this.fly(w, me, c.x, c.y - fp(30));
    }
    if (g.k === 'claim') return this.fly(w, me, g.x, g.y - fp(20));
    if (g.k !== 'hunt' || g.target < 0) return this.fly(w, me, g.x || me.x, g.y || fp(300));
    const q = s.players[g.target],
      o = seen[g.target];
    if (!q.alive || !(this.cheatVision || visibleTo(s, w, me.team, q))) {
      this.think = 0;
      this.duel = 0;
      return 0;
    }
    if (q.form === 'matriarch' && this.rivalReady(o)) {
      // she can dive: wait just outside her reach, a little above, for her to commit to something
      const side0 = wdx(o.x, me.x) >= 0 ? 1 : -1,
        D = this.zone(w);
      this.duel++;
      if (this.duel > 300) {
        this.duel = 0;
        this.bored = 420 + Math.floor(this.rng() * 240);
        this.boredOf = q.slot;
        this.think = 0;
      }
      return this.fly(w, me, o.x + side0 * (D + fp(30)), Math.max(fp(140), o.y - fp(60)));
    }
    if (q.form === 'matriarch') {
      // a stalemate (long chase, or both pinned near the top) ends with this bot breaking off
      this.duel += me.y < CEIL ? 3 : 1;
      if (this.duel > 300) {
        this.duel = 0;
        this.bored = 420 + Math.floor(this.rng() * 240);
        this.boredOf = q.slot;
        this.think = 0;
      }
    } else this.duel = 0;
    // aim at where the target was a reaction-time ago, plus aim noise
    const dx = wdx(me.x, o.x) + this.noise[0],
      dy = o.y - me.y + this.noise[1],
      side = dx >= 0 ? 1 : -1;
    // a miss leaves her without a dive to answer with, so with the rival Matriarch close she only dives at her or when bold enough
    const exposed =
      q.form !== 'matriarch' &&
      s.players.some(
        (r) =>
          r.team !== me.team &&
          r.form === 'matriarch' &&
          seen[r.slot].alive &&
          Math.abs(wdx(me.x, seen[r.slot].x)) < fp(220) &&
          Math.abs(seen[r.slot].y - me.y) < fp(220),
      );
    if (exposed && this.wary < 0) this.wary = this.rng() < this.p.risk * 0.6 * (1 - careful) ? 0 : 1;
    if (exposed && this.press) this.wary = 0; // stopping them is worth being caught without a dive
    if (!exposed) this.wary = -1;
    if (me.diveCd === 0 && this.wary !== 1 && this.redive === 0) {
      // she judges the dive by eye: a misjudged distance (twice the aim error) makes her whiff like a player does.
      // The dive's hit box is wide (~28 px each side of a straight drop), so aim noise alone never missed a still target.
      const ddx = dx + this.noise[2],
        ddy = dy + this.noise[3],
        dside = ddx >= 0 ? 1 : -1;
      const ax = Math.abs(ddx);
      const act = me.prev & B.ACT ? 0 : B.ACT;
      // fire only when the target sits inside the dive's real reach (speed x duration):
      // straight ~126 px, diagonal ~89 px on each axis
      const reach = w.tun.mDive * w.tun.mDiveTicks,
        diag = w.tun.mDiveDiag * w.tun.mDiveTicks;
      if (ax < fp(22) && ddy > fp(10) && ddy < reach - fp(6)) return B.D | act;
      if (ddy > fp(16) && ddy < diag && Math.abs(ax - ddy) < fp(30))
        return (dside > 0 ? B.R : B.L) | B.D | act;
      if (ax < reach - fp(10) && Math.abs(ddy) < fp(18)) return (dside > 0 ? B.R : B.L) | act;
    }
    // hover on the 45-degree line above the target, where a diagonal dive connects: on our side of it, or (sharp) on
    // the side away from the rival Matriarch, so she has to come past the target to reach us
    let hs = side;
    const rv2 = q.form !== 'matriarch' && this.sharp ? this.rival(s, me) : null;
    if (rv2) hs = wdx(o.x, seen[rv2.slot].x) >= 0 ? 1 : -1;
    return this.fly(w, me, me.x + dx - hs * fp(56), Math.max(fp(140), me.y + dy - fp(56)));
  }
}

/** Default bot line-ups by role. */
export const MATRIARCH_BOTS = ['usurper', 'opportunist', 'harrier', 'bulwark', 'gambler'];
export const GLIMMER_BOTS = [
  'forager',
  'shepherd',
  'stargazer',
  'harrier',
  'opportunist',
  'bulwark',
  'gambler',
];
export function pickBots(
  seed: number,
  team: number,
  glimmers: number,
): { matriarch: string; glimmers: string[] } {
  const r = mulberry(seed * 31 + team * 977 + 5);
  const g = [...GLIMMER_BOTS];
  for (let i = g.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [g[i], g[j]] = [g[j], g[i]];
  }
  // always keep a forager and a shepherd if there is room, so every race is contested
  // small teams take the core in a seed-picked order, so a 2v2 or 3v3 isn't always forager + shepherd
  // (which left constellation with no one going for it)
  const core = ['forager', 'shepherd', 'stargazer'];
  for (let i = core.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [core[i], core[j]] = [core[j], core[i]];
  }
  const rest = g.filter((x) => !core.includes(x));
  const picks = [...core, ...rest].slice(0, glimmers);
  return { matriarch: MATRIARCH_BOTS[Math.floor(r() * MATRIARCH_BOTS.length)], glimmers: picks };
}
