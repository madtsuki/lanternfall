// PixiJS renderer. Reads State only (AGENTS.md §3): never writes it.
import { Application, Assets, Container, Sprite, Graphics, Rectangle, Texture, Text } from 'pixi.js';
import {
  State,
  Player,
  Ev,
  TEAM,
  isDark,
  visibleTo,
  dims,
  lanceBoxOf,
  depositTicksOf,
  aimOf,
  beetleAction,
  socketsFor,
  holdFor,
  regrowFor,
} from '../sim/sim';
import { AIM } from '../sim/bits';
import { World, FP, TILE, WIDTH, HEIGHT, wdx, wdy, isSolid, tileAt } from '../sim/world';
import { options, teamCol, onOptions, type Options } from './options';
import { t as translate } from './i18n';
/** in-canvas text: the display face, then system faces that cover the scripts it lacks (Cyrillic, CJK, Arabic) */
const TEXT_FONT = 'Fredoka, Trebuchet MS, system-ui, sans-serif';
import { hatAnchor } from './cosmetics';

export interface Asset {
  id: string;
  path: string;
  kind: string;
  w?: number;
  h?: number;
  pivot?: [number, number];
  worldScale?: number;
  group?: string;
  desc?: string;
  team?: string;
  palette?: string;
  base?: string;
}

const px = (v: number) => v / FP;
const PING_COL = 0xffd54a;
const SEED_COL = 0xc8ff3c;

interface Fx {
  s: Sprite;
  life: number;
  max: number;
  vy: number;
  grow: number;
  vx?: number;
  spin?: number;
}
/** a dot of light: dust, sparks, embers. Drawn into one Graphics per frame. */
interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  life: number;
  max: number;
  r: number;
  col: number;
  add?: boolean;
}
/** per-firefly feel state the renderer keeps for itself: squash and stretch, hit flash */
interface Feel {
  ground: boolean;
  vy: number;
  land: number;
  lift: number;
  flash: number;
}

/** the tallest hat reaches this far above its brim, in hat units (the bunny ears and party hat: about 21) */
const HAT_HEIGHT = 23;
/** clear air between the top of a hat and the marker over this screen's player */
const MARKER_GAP = 8;
/** the wardrobe's firefly: drawn this many times the art's size, with this much room above the art for a tall hat */
const PREVIEW_SCALE = 2;
const PREVIEW_HEADROOM = 16;

export class Renderer {
  app = new Application();
  private tex = new Map<string, Texture>();
  private meta = new Map<string, Asset>();
  /** team-coloured art: the classic texture per base id, and each palette's variant asset (loaded on first use) */
  private classic = new Map<string, Texture>();
  private variants = new Map<string, Asset>();
  private variantTex = new Map<string, Texture>();
  private base = '';
  private paletteReq = 0;
  private root = new Container();
  private world!: World;
  private moon!: Sprite;
  private kilns: Sprite[] = [];
  private stones: Sprite[] = [];
  private pods: Sprite[] = [];
  private podSeeds: number[] = [];
  /** a lit moonstone's team glow behind it and its team crest above it (moon or sun: not colour alone, AGENTS.md §9) */
  private stoneGlow: Sprite[] = [];
  private stoneCrest: Sprite[] = [];
  private beetleTip!: Text;
  private sockets: Sprite[][] = [[], []];
  private beetle!: Sprite;
  private players: Sprite[] = [];
  private halos: Sprite[] = [];
  /** team emblems: a small moon or sun on each firefly (Options: team emblems), so teams differ by shape too */
  private emblems: Sprite[] = [];
  /** hats and trails from the wardrobe (src/client/cosmetics.ts), by slot */
  cosmetics: ({ hat: string; trail: number } | null)[] = [];
  private bolts: Sprite[] = [];
  private loose: Sprite[] = [];
  private fx: Fx[] = [];
  private dynamic = new Container();
  private fxLayer = new Container();
  private overlay = new Graphics();
  private dark = new Graphics();
  private debugG = new Graphics();
  private moteG = new Graphics();
  private motes: Mote[] = [];
  private flashG = new Graphics();
  private feel: Feel[] = [];
  /** screen shake: trauma 0..1 decays each tick; the offset is trauma² (Eiserloh, GDC 2016) */
  private trauma = 0;
  private flashT = 0;
  private lastTick = -1;
  private prev: { x: number; y: number }[] = [];
  debug = false;
  /** slots controlled on this device: marked with an arrow */
  locals: number[] = [];
  /** First Night: where the guide points (world px), drawn as a bobbing arrow */
  guide: { x: number; y: number } | null = null;
  /** name tags over fireflies (party mode: who holds which phone), by slot */
  labels: (string | null)[] = [];
  private tags: Text[] = [];
  private tagLayer = new Container();

  async init(el: HTMLElement, assets: Asset[], base: string, onProgress: (f: number) => void) {
    await this.app.init({
      width: 1920,
      height: 1080,
      background: '#07101e',
      antialias: true,
      autoStart: false,
      sharedTicker: false,
    });
    this.app.canvas.id = 'stage';
    el.appendChild(this.app.canvas);
    this.base = base;
    for (const a of assets) if (a.palette && a.base) this.variants.set(a.id, a);
    // classic art for everything, plus the variants for the Team colours option in use; other palettes load when picked
    const svgs = assets.filter(
      (a) => a.kind === 'svg' && a.group !== 'maps' && (!a.palette || a.palette === options.palette),
    );
    let done = 0;
    await Promise.all(
      svgs.map(async (a) => {
        const t = await this.loadSvg(a);
        if (a.palette) this.variantTex.set(a.id, t);
        else {
          this.tex.set(a.id, t);
          this.meta.set(a.id, a);
        }
        onProgress(++done / svgs.length);
      }),
    );
    for (const a of this.variants.values())
      if (this.tex.has(a.base!)) this.classic.set(a.base!, this.tex.get(a.base!)!);
    onOptions((o) => void this.usePalette(o.palette));
    this.app.stage.addChild(this.root);
  }

  private loadSvg(a: Asset) {
    return Assets.load<Texture>({
      alias: a.id,
      src: this.base + a.path,
      data: { resolution: a.group === 'characters' || a.group === 'fx' ? 2 : 1 },
    });
  }

  /** points every team-coloured id at the given palette's art and swaps it on the sprites already on stage */
  private async usePalette(pal: Options['palette']) {
    const req = ++this.paletteReq;
    const want =
      pal === 'classic'
        ? []
        : [...this.variants.values()].filter((a) => a.palette === pal && !this.variantTex.has(a.id));
    const loaded = await Promise.all(want.map(async (a) => [a.id, await this.loadSvg(a)] as const));
    for (const [id, t] of loaded) this.variantTex.set(id, t);
    if (req !== this.paletteReq) return; // a later pick won
    const swap = new Map<Texture, Texture>();
    for (const [base, t0] of this.classic) {
      const next = (pal !== 'classic' && this.variantTex.get(`${base}@${pal}`)) || t0,
        cur = this.tex.get(base)!;
      if (cur !== next) {
        swap.set(cur, next);
        this.tex.set(base, next);
      }
    }
    if (!swap.size) return;
    const walk = (c: Container) => {
      for (const ch of c.children) {
        if (ch instanceof Sprite) {
          const n = swap.get(ch.texture);
          if (n) ch.texture = n;
        }
        walk(ch as Container);
      }
    };
    walk(this.app.stage);
  }

  private spr(id: string, scale = 1): Sprite {
    const t = this.tex.get(id);
    if (!t) throw new Error(`missing texture ${id}`);
    const s = new Sprite(t);
    const m = this.meta.get(id);
    if (m?.pivot && m.w && m.h) s.anchor.set(m.pivot[0] / m.w, m.pivot[1] / m.h);
    s.scale.set(scale);
    return s;
  }
  private setTex(s: Sprite, id: string) {
    const t = this.tex.get(id);
    if (t && s.texture !== t) s.texture = t;
  }

  /** Build the static scene for a match. */
  setup(w: World, s: State) {
    this.world = w;
    // the last match's scene: free its sprites, drawings and name tags now instead of leaving them to the renderer's
    // idle collection (this runs on every menu preview, rematch and replay). The three layers that are reused are
    // taken out first, and textures are shared (this.tex), so they stay: destroy() leaves them alone by default.
    this.root.removeChild(this.overlay, this.dark, this.debugG);
    for (const c of this.root.removeChildren()) c.destroy({ children: true });
    this.kilns = [];
    this.stones = [];
    this.stoneGlow = [];
    this.stoneCrest = [];
    this.pods = [];
    this.podSeeds = s.pods.map((k) => k.seeds);
    this.sockets = [[], []];
    this.players = [];
    this.halos = [];
    this.emblems = [];
    this.bolts = [];
    this.loose = [];
    this.fx = [];
    this.dynamic = new Container();
    this.fxLayer = new Container();
    this.moteG = new Graphics();
    this.flashG = new Graphics();
    this.motes = [];
    this.trauma = 0;
    this.flashT = 0;
    this.lastTick = s.tick;
    this.feel = s.players.map((p) => ({ ground: p.onGround, vy: p.vy, land: 0, lift: 0, flash: 0 }));
    this.root.position.set(0, 0);
    const bg = new Container();
    bg.addChild(this.spr('bg.sky'));
    this.moon = this.spr('bg.moon', 0.9);
    bg.addChild(this.moon);
    const trees = this.spr('bg.far_trees');
    trees.y = 540;
    bg.addChild(trees);
    this.root.addChild(bg);

    const tiles = new Container();
    const m = w.map,
      theme = m.theme;
    const at = (r: number, c: number) => m.tiles[r]?.[((c % m.width) + m.width) % m.width] ?? '.';
    // decoration only (never read by the sim): a fixed per-tile hash picks where vines hang, so every client agrees
    const hash = (r: number, c: number) => ((r * 73856093) ^ (c * 19349663)) >>> 0;
    const vine = (r: number, c: number, len: number) => {
      for (let k = 0; k < len && at(r + k, c) === '.'; k++) {
        const v = this.spr('world.tile_vine');
        v.position.set(c * 40, (r + k) * 40);
        v.alpha = 0.85 - k * 0.2;
        tiles.addChild(v);
      }
    };
    m.tiles.forEach((row, r) =>
      [...row].forEach((ch, c) => {
        if (ch === '#') {
          // Rootfall is inside a tree: stone that is not a walking surface shows as bark
          const top = r === 0 || at(r - 1, c) !== '#';
          const t = this.spr(
            theme === 'roots' && !top ? 'world.tile_bark' : top ? 'world.tile_stone_top' : 'world.tile_stone',
          );
          t.position.set(c * 40, r * 40);
          tiles.addChild(t);
          if (theme && at(r + 1, c) === '.' && hash(r, c) % 5 === 0)
            vine(r + 1, c, 1 + ((hash(r, c) >> 4) % 2));
        }
        if (ch === '=') {
          const t = this.spr('world.tile_branch');
          t.position.set(c * 40, r * 40);
          tiles.addChild(t);
          if (theme === 'roots' && at(r + 1, c) === '.' && hash(r, c) % 4 === 0)
            vine(r + 1, c, 1 + ((hash(r, c) >> 4) % 3));
        }
        if (ch === '^') {
          const t = this.spr('world.tile_mushroom');
          t.position.set(c * 40, r * 40);
          tiles.addChild(t);
        }
      }),
    );
    // a gap in the floor of a vertically wrapping map: mist pours out of it, and down from the top edge above it
    if (m.wrapY) {
      const last = m.tiles[m.height - 1];
      for (let c = 0; c < m.width; c++) {
        if (last[c] !== '.' || (c > 0 && last[c - 1] === '.')) continue;
        let n = 0;
        while (c + n < m.width && last[c + n] === '.') n++;
        const cx = (c + n / 2) * 40,
          sx = ((n * 40) / 80) * 1.25;
        const lo = this.spr('world.wrap_mist');
        lo.position.set(cx, 1080);
        lo.scale.set(sx, 1);
        tiles.addChild(lo);
        const hi = this.spr('world.wrap_mist');
        hi.position.set(cx, 0);
        hi.scale.set(sx, -1);
        tiles.addChild(hi);
      }
    }
    this.root.addChild(tiles);

    const objs = new Container();
    for (const o of w.map.objects) {
      if (o.type === 'lantern_post') {
        const l = this.spr('world.lantern_post');
        l.position.set(o.x, o.y);
        objs.addChild(l);
      }
      if (o.type === 'beetle_gate') {
        const g = this.spr(`world.beetle_gate_${o.team}`);
        g.position.set(o.x, o.y);
        if (o.team === 'dawn') g.scale.x = -1;
        objs.addChild(g);
      }
      if (o.type === 'hearth') {
        const t = o.team === 'dusk' ? 0 : 1;
        const h = this.spr(`world.hearth_${o.team}`);
        h.position.set(o.x, o.y);
        objs.addChild(h);
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 4; i++) {
            const sd = this.spr('world.glowseed', 1.05);
            sd.anchor.set(0.5);
            sd.position.set(o.x - 120 + 60 + i * 40, o.y - 200 + 74 + j * 32);
            sd.visible = false;
            objs.addChild(sd);
            this.sockets[t].push(sd);
          }
      }
    }
    s.kilns.forEach((k) => {
      const sp = this.spr(`world.kiln_neutral_${k.type}`);
      sp.position.set(px(k.x), px(k.y));
      objs.addChild(sp);
      this.kilns.push(sp);
    });
    s.stones.forEach((k) => {
      const glow = this.spr('fx.glow_halo');
      glow.anchor.set(0.5);
      glow.position.set(px(k.x), px(k.y) - 50);
      glow.blendMode = 'add';
      glow.visible = false;
      const sp = this.spr('world.moonstone_neutral');
      sp.position.set(px(k.x), px(k.y));
      const crest = this.spr('ui.crest_dusk', 0.32);
      crest.anchor.set(0.5);
      crest.position.set(px(k.x), px(k.y) - 126);
      crest.visible = false;
      objs.addChild(glow, sp, crest);
      this.stoneGlow.push(glow);
      this.stones.push(sp);
      this.stoneCrest.push(crest);
    });
    s.pods.forEach((k) => {
      const sp = this.spr('world.seedpod_1');
      sp.position.set(px(k.x), px(k.y));
      objs.addChild(sp);
      this.pods.push(sp);
    });
    this.root.addChild(objs);

    this.beetle = this.spr('world.beetle_idle', 0.9);
    this.dynamic.addChild(this.beetle);
    for (const p of s.players) {
      const halo = this.spr('fx.glow_halo', 0.7);
      halo.anchor.set(0.5);
      halo.tint = teamCol(p.team);
      halo.alpha = 0.35;
      halo.visible = false;
      this.dynamic.addChild(halo);
      this.halos.push(halo);
      const sp = this.spr(
        `characters.${TEAM[p.team]}.${p.role === 'matriarch' ? 'matriarch_idle' : 'glimmer_idle'}`,
      );
      this.dynamic.addChild(sp);
      this.players.push(sp);
      const em = this.spr(`ui.crest_${TEAM[p.team]}`, 0.1);
      em.anchor.set(0.5);
      em.visible = false;
      this.dynamic.addChild(em);
      this.emblems.push(em);
    }
    const frame = this.spr('bg.leaf_frame');
    frame.alpha = 0.85;
    this.root.addChild(frame);
    this.root.addChild(this.dynamic, this.overlay, this.fxLayer, this.moteG);
    this.tags = [];
    this.tagLayer = new Container();
    this.beetleTip = new Text({
      text: '',
      style: {
        fontFamily: TEXT_FONT,
        fontWeight: '700',
        fontSize: 24,
        fill: 0xffffff,
        stroke: { color: 0x02060c, width: 6, join: 'round' },
      },
    });
    this.beetleTip.anchor.set(0.5, 1);
    this.beetleTip.visible = false;
    this.tagLayer.addChild(this.beetleTip);
    this.root.addChild(this.dark, this.tagLayer, this.debugG, this.flashG);
    this.capture(s);
  }

  /** Call before each sim step so frames can interpolate between ticks. */
  capture(s: State) {
    this.prev = s.players.map((p) => ({ x: p.x, y: p.y }));
  }

  events(evs: Ev[], s: State) {
    const mine = (slot: unknown) => typeof slot === 'number' && this.locals.includes(slot);
    for (const e of evs) {
      const at = (slot: number) => s.players[slot];
      if (e.e === 'kill') {
        const x = e.x as number,
          y = (e.y as number) - 14,
          v = e.victim as number,
          k = e.by as number;
        // the victim leaves a white ghost of its last pose that bursts outward: the hit reads even though it is gone this tick
        const vs = this.players[v];
        if (vs?.visible) {
          const gh = new Sprite(vs.texture);
          gh.anchor.copyFrom(vs.anchor);
          gh.scale.copyFrom(vs.scale);
          gh.position.copyFrom(vs.position);
          gh.rotation = vs.rotation;
          gh.tint = 0xffffff;
          gh.blendMode = 'add';
          this.fxLayer.addChild(gh);
          this.fx.push({ s: gh, life: 12, max: 12, vy: -0.6, grow: 0.025 * Math.sign(gh.scale.y) });
        }
        this.burst('fx.hit_burst', x, y, 18, 0.9, 0.02);
        this.burst('fx.death_puff', x, y, 34, 1, 0.015, -0.4);
        const col = teamCol(at(v).team);
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          this.mote(
            x,
            y,
            Math.cos(a) * (2 + (i % 3)),
            Math.sin(a) * (2 + (i % 3)) - 1,
            0.08,
            26,
            3,
            i % 2 ? col : 0xffffff,
            true,
          );
        }
        if (k >= 0 && this.feel[k]) this.feel[k].flash = 6; // the striker flashes white for a moment: you landed it
        this.shake(mine(v) || mine(k) ? 0.45 : at(v).form === 'matriarch' ? 0.5 : 0.18);
      } else if (e.e === 'transform') {
        const p = at(e.slot as number);
        this.burst(`fx.transform_burst_${TEAM[p.team]}`, px(p.x), px(p.y) - 16, 26, 0.6, 0.04);
        this.ring(px(p.x), px(p.y) - 16, teamCol(p.team), 18);
      } else if (e.e === 'deposit') {
        const p = at(e.slot as number);
        this.burst('fx.deposit_ring', px(p.x), px(p.y) - 14, 24, 0.8, 0.05);
        for (let i = 0; i < 10; i++)
          this.mote(
            px(p.x) + (i - 5) * 3,
            px(p.y) - 20,
            (i - 5) * 0.35,
            -3 - (i % 4),
            0.06,
            40,
            2.5,
            SEED_COL,
            true,
          );
      } else if (e.e === 'seed_picked') {
        const p = at(e.slot as number);
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          this.mote(px(p.x), px(p.y) - 24, Math.cos(a) * 2.2, Math.sin(a) * 2.2, 0, 18, 2.5, SEED_COL, true);
        }
      } else if (e.e === 'spawn') {
        const p = at(e.slot as number);
        this.ring(px(p.x), px(p.y) - 14, teamCol(p.team), 16);
      } else if (e.e === 'stone_lit') {
        const st = s.stones[e.stone as number];
        for (let i = 0; i < 6; i++)
          this.burst('fx.spark', px(st.x) + (i - 2.5) * 14, px(st.y) - 60 - (i % 2) * 20, 30, 1, 0.01, -0.8);
        this.ring(px(st.x), px(st.y) - 50, teamCol(e.team === 'dusk' ? 0 : 1), 30);
        this.shake(0.12);
      } else if (e.e === 'clash' || e.e === 'block') {
        const p = at((e.a ?? e.slot) as number),
          q = typeof e.b === 'number' ? at(e.b) : p;
        const cx = px(p.x) + wdx(p.x, q.x) / FP / 2,
          cy = (px(p.y) + px(q.y)) / 2 - 18;
        this.burst('fx.spark', cx, cy, 16, 1.4, 0.03);
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          this.mote(cx, cy, Math.cos(a) * 4, Math.sin(a) * 4, 0.15, 14, 2, 0xfff4c0, true);
        }
        this.shake(0.22);
      } else if (e.e === 'kiln_claimed') {
        const k = s.kilns[e.kiln as number];
        this.burst(`fx.transform_burst_${e.team}`, px(k.x), px(k.y) - 90, 22, 0.5, 0.03);
      } else if (e.e === 'wick_lost') {
        const t = e.team === 'dusk' ? 0 : 1;
        const p = s.players.find((q) => q.team === t && q.role === 'matriarch');
        if (p) this.burst('fx.wick_smoke', px(p.x), px(p.y) - 30, 50, 2, 0.01, -1);
        this.shake(0.6);
        this.flashT = 8;
      } else if (e.e === 'moonset' || e.e === 'overtime') this.shake(0.35);
      else if (e.e === 'win') this.flashT = 6;
    }
    // the match ends calmly: the winning blow (a snuffed wick, a takedown) lands on the same tick, so its shake would
    // stack into the biggest jolt of the match right as everyone reads the result. Settle to a small nudge instead.
    if (evs.some((e) => e.e === 'win')) this.trauma = Math.min(this.trauma, 0.2);
  }

  private shake(add: number) {
    this.trauma = Math.min(1, this.trauma + add);
  }
  private mote(
    x: number,
    y: number,
    vx: number,
    vy: number,
    g: number,
    life: number,
    r: number,
    col: number,
    add = false,
  ) {
    if (this.motes.length > 600) return;
    this.motes.push({ x, y, vx, vy, g, life, max: life, r, col, add });
  }
  /** an expanding ring of dots (spawn pop, upgrade, stone lit) */
  private ring(x: number, y: number, col: number, n: number) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      this.mote(x, y, Math.cos(a) * 3.2, Math.sin(a) * 3.2, 0, 16, 2.5, col, true);
    }
  }

  private burst(id: string, x: number, y: number, life: number, scale: number, grow: number, vy = 0) {
    const s = this.spr(id, scale);
    s.anchor.set(0.5);
    s.position.set(x, y);
    this.fxLayer.addChild(s);
    this.fx.push({ s, life, max: life, vy, grow });
  }

  private captionT: Text | null = null;
  /** a title across the top of the playfield (instant replays and clips: the DOM HUD is not part of a recording) */
  setCaption(text: string) {
    if (!this.captionT) {
      this.captionT = new Text({
        text: '',
        style: {
          fontFamily: TEXT_FONT,
          fontWeight: '700',
          fontSize: 44,
          fill: 0xffffff,
          stroke: { color: 0x02060c, width: 8, join: 'round' },
          align: 'center',
        },
      });
      this.captionT.anchor.set(0.5, 0);
      this.captionT.position.set(960, 24);
    }
    this.captionT.text = text;
    this.captionT.visible = !!text;
    if (text && this.captionT.parent !== this.app.stage) this.app.stage.addChild(this.captionT);
  }

  /** a wardrobe hat at (x, y) = where it sits on the head, scale k, tilt r radians */
  hat(g: Graphics, id: string, x: number, y: number, k: number, r: number, flip = 1) {
    const P = (pts: number[]) => {
      const out: number[] = [];
      for (let i = 0; i < pts.length; i += 2) {
        const dx = pts[i] * k * flip,
          dy = pts[i + 1] * k;
        out.push(x + dx * Math.cos(r) - dy * Math.sin(r), y + dx * Math.sin(r) + dy * Math.cos(r));
      }
      return out;
    };
    const C = (ax: number, dy: number) => {
      const dx = ax * flip;
      return [
        x + (dx * Math.cos(r) - dy * Math.sin(r)) * k,
        y + (dx * Math.sin(r) + dy * Math.cos(r)) * k,
      ] as const;
    };
    const ink = { width: 2.5 * k, color: 0x02060c };
    if (id === 'leaf') {
      g.poly(P([-2, 0, -12, -10, -4, -22, 6, -16, 4, -4]))
        .fill({ color: 0x3f9a52 })
        .stroke(ink);
      g.moveTo(...C(0, -2))
        .lineTo(...C(-2, -16))
        .stroke({ width: 2 * k, color: 0x1f5530 });
    } else if (id === 'acorn') {
      g.poly(P([-11, 0, -10, -7, -5, -11, 5, -11, 10, -7, 11, 0]))
        .fill({ color: 0x8a5a2b })
        .stroke(ink);
      g.rect(...C(-1.5, -16), 3 * k, 6 * k).fill({ color: 0x5a3d2b });
    } else if (id === 'mushroom') {
      g.poly(P([-13, 0, -11, -8, -5, -13, 5, -13, 11, -8, 13, 0]))
        .fill({ color: 0xe5484d })
        .stroke(ink);
      for (const [dx, dy] of [
        [-5, -7],
        [4, -9],
        [8, -3],
      ])
        g.circle(...C(dx, dy), 2 * k).fill({ color: 0xffffff });
    } else if (id === 'flower') {
      for (let a = 0; a < 5; a++) {
        const an = (a * Math.PI * 2) / 5;
        g.circle(...C(Math.cos(an) * 6, -8 + Math.sin(an) * 6), 4.2 * k)
          .fill({ color: 0xff9ad5 })
          .stroke({ width: 1.5 * k, color: 0x02060c });
      }
      g.circle(...C(0, -8), 3.4 * k).fill({ color: 0xffd54a });
    } else if (id === 'crown')
      g.poly(P([-11, 0, -12, -13, -6, -6, 0, -15, 6, -6, 12, -13, 11, 0]))
        .fill({ color: 0xffd23f })
        .stroke(ink);
    else if (id === 'star') {
      const pts: number[] = [];
      for (let a = 0; a < 10; a++) {
        const an = -Math.PI / 2 + (a * Math.PI) / 5,
          rr = a % 2 ? 5 : 11;
        pts.push(Math.cos(an) * rr, -11 + Math.sin(an) * rr);
      }
      g.poly(P(pts)).fill({ color: 0xfff27a }).stroke(ink);
    }
    // holiday hats: muted colours, dark outlines, nothing in team violet/orange, swift cyan or seed lime
    else if (id === 'santa') {
      g.poly(P([-10, -2, 10, -2, 5, -11, -4, -17, -11, -16]))
        .fill({ color: 0xb3242c })
        .stroke(ink);
      g.poly(P([-12, 1, 12, 1, 12, -4, -12, -4]))
        .fill({ color: 0xf2efe6 })
        .stroke(ink);
      g.circle(...C(-12, -15), 3.4 * k)
        .fill({ color: 0xf2efe6 })
        .stroke({ width: 1.5 * k, color: 0x02060c });
    } else if (id === 'antlers') {
      const lines = [
        [-4, 0, -8, -15],
        [-6.5, -9, -12, -11],
        [-7.5, -13, -5, -18],
        [4, 0, 8, -15],
        [6.5, -9, 12, -11],
        [7.5, -13, 5, -18],
      ];
      for (const [w, c] of [
        [5, 0x02060c],
        [2.6, 0x9a7650],
      ] as const)
        for (const [x0, y0, x1, y1] of lines)
          g.moveTo(...C(x0, y0))
            .lineTo(...C(x1, y1))
            .stroke({ width: w * k, color: c, cap: 'round' });
    } else if (id === 'beanie') {
      g.poly(P([-11, 0, -10, -8, -5, -12, 5, -12, 10, -8, 11, 0]))
        .fill({ color: 0xe8ecf2 })
        .stroke(ink);
      g.poly(P([-11, 1, 11, 1, 11, -3.5, -11, -3.5]))
        .fill({ color: 0x6b84a8 })
        .stroke({ width: 1.5 * k, color: 0x02060c });
      g.circle(...C(0, -14), 3.4 * k)
        .fill({ color: 0xe8ecf2 })
        .stroke({ width: 1.5 * k, color: 0x02060c });
    } else if (id === 'party') {
      g.poly(P([-8, 0, 8, 0, 1, -19]))
        .fill({ color: 0xc8558f })
        .stroke(ink);
      for (const [dx, dy] of [
        [-3, -4],
        [3, -7],
        [0, -12],
      ])
        g.circle(...C(dx, dy), 1.6 * k).fill({ color: 0xfff3c4 });
      g.circle(...C(1, -20), 2.6 * k)
        .fill({ color: 0xfff3c4 })
        .stroke({ width: 1.5 * k, color: 0x02060c });
    } else if (id === 'lantern') {
      g.moveTo(...C(0, -2))
        .lineTo(...C(0, -4))
        .stroke({ width: 2 * k, color: 0x02060c });
      g.ellipse(...C(0, -10), 8 * k, 6.5 * k)
        .fill({ color: 0xc8302f })
        .stroke(ink);
      g.moveTo(...C(0, -16.5))
        .lineTo(...C(0, -3.5))
        .stroke({ width: 1.2 * k, color: 0x7d1a1a });
      for (const dy of [-17.5, -3.5])
        g.poly(P([-4, dy - 1.3, 4, dy - 1.3, 4, dy + 1.3, -4, dy + 1.3]))
          .fill({ color: 0xd9a441 })
          .stroke({ width: 1.2 * k, color: 0x02060c });
    } else if (id === 'heart') {
      for (const sx of [-1, 1]) {
        g.moveTo(...C(sx * 3, 0))
          .lineTo(...C(sx * 6, -10))
          .stroke({ width: 1.6 * k, color: 0x02060c });
        const hx = sx * 6.5,
          hy = -13;
        g.circle(...C(hx - 2.2, hy), 2.6 * k).fill({ color: 0xe0607e });
        g.circle(...C(hx + 2.2, hy), 2.6 * k).fill({ color: 0xe0607e });
        g.poly(P([hx - 4.6, hy + 0.6, hx + 4.6, hy + 0.6, hx, hy + 5.5])).fill({ color: 0xe0607e });
      }
    } else if (id === 'shamrock') {
      g.moveTo(...C(0, 0))
        .lineTo(...C(2, -7))
        .stroke({ width: 2 * k, color: 0x1f5e3a });
      for (const an of [-Math.PI / 2, Math.PI / 6, (Math.PI * 5) / 6])
        g.circle(...C(Math.cos(an) * 4.2, -11 + Math.sin(an) * 4.2), 4 * k)
          .fill({ color: 0x2e8b57 })
          .stroke({ width: 1.5 * k, color: 0x02060c });
    } else if (id === 'bunny') {
      g.poly(P([-6, 0, -10, -9, -9, -21, -5, -21, -3, -9, -2, 0]))
        .fill({ color: 0xeee6e0 })
        .stroke(ink);
      g.poly(P([4, 0, 5, -9, 10, -18, 13, -16, 9, -8, 7, 0]))
        .fill({ color: 0xeee6e0 })
        .stroke(ink);
      g.poly(P([-6, -5, -8, -11, -7.5, -18, -6, -18, -5, -11])).fill({ color: 0xe3a2b3 });
      g.poly(P([6, -5, 7, -9, 10.5, -15.5, 11.5, -15, 8, -8])).fill({ color: 0xe3a2b3 });
    } else if (id === 'sparkler') {
      g.moveTo(...C(2, 0))
        .lineTo(...C(6, -13))
        .stroke({ width: 2 * k, color: 0x8a8f99 });
      const pts: number[] = [];
      for (let a = 0; a < 8; a++) {
        const an = (a * Math.PI) / 4,
          rr = a % 2 ? 1.8 : 5.5;
        pts.push(6.5 + Math.cos(an) * rr, -16 + Math.sin(an) * rr);
      }
      g.poly(P(pts))
        .fill({ color: 0xfff3c4 })
        .stroke({ width: 1.2 * k, color: 0x02060c });
      for (const [dx, dy] of [
        [12, -19],
        [1, -21],
        [11, -11],
      ])
        g.circle(...C(dx, dy), 1 * k).fill({ color: 0xfff3c4 });
    } else if (id === 'straw') {
      g.ellipse(...C(0, -1), 15 * k, 3.4 * k)
        .fill({ color: 0xd9b86a })
        .stroke(ink);
      g.poly(P([-7, -1, -6, -9, 6, -9, 7, -1]))
        .fill({ color: 0xd9b86a })
        .stroke(ink);
      g.poly(P([-6.7, -3.5, 6.7, -3.5, 6.5, -5.5, -6.5, -5.5])).fill({ color: 0xa8423a });
    } else if (id === 'witch') {
      g.ellipse(...C(0, -1), 13 * k, 3 * k)
        .fill({ color: 0x33373f })
        .stroke({ width: 1.8 * k, color: 0xc9ced8 });
      g.poly(P([-7, -1, 7, -1, 3, -12, 9, -20]))
        .fill({ color: 0x33373f })
        .stroke({ width: 1.8 * k, color: 0xc9ced8 });
      g.poly(P([-6.4, -3, 6.4, -3, 5.6, -5.5, -5.6, -5.5])).fill({ color: 0xb08a3e });
    } else if (id === 'ghost') {
      const pts: number[] = [];
      for (let a = 0; a <= 8; a++) {
        const an = Math.PI + (a * Math.PI) / 8;
        pts.push(Math.cos(an) * 7, -10 + Math.sin(an) * 7);
      }
      pts.push(7, 0, 4.7, -2, 2.3, 0, 0, -2, -2.3, 0, -4.7, -2, -7, 0);
      g.poly(P(pts)).fill({ color: 0xeef0f6, alpha: 0.92 }).stroke(ink);
      for (const dx of [-2.5, 2.5]) g.circle(...C(dx, -10), 1.3 * k).fill({ color: 0x02060c });
    } else if (id === 'diya') {
      g.poly(P([-0.5, -17, 2.8, -9.5, 0, -6, -2.8, -9.5]))
        .fill({ color: 0xffd27a })
        .stroke({ width: 1.2 * k, color: 0x02060c });
      g.poly(P([-10, -5, 10, -5, 12, -7, 6, 0, -6, 0]))
        .fill({ color: 0x8e4a2e })
        .stroke(ink);
      g.poly(P([-6, -3, 6, -3, 5, -1.5, -5, -1.5])).fill({ color: 0xd9a441 });
    } else if (id === 'maple') {
      const pts: number[] = [];
      for (let a = 0; a < 10; a++) {
        const an = -Math.PI / 2 + (a * Math.PI) / 5,
          rr = a % 2 ? 4.2 : a === 4 || a === 6 ? 7 : 10;
        pts.push(Math.cos(an) * rr, -11 + Math.sin(an) * rr);
      }
      g.moveTo(...C(0, 0))
        .lineTo(...C(0, -6))
        .stroke({ width: 2 * k, color: 0x5a2d1e });
      g.poly(P(pts)).fill({ color: 0xa63a2a }).stroke(ink);
    }
  }

  draw(s: State, alpha: number, viewerTeam: number) {
    const w = this.world,
      t = w.tun;
    const calm = options.reduceMotion;
    // effects age by sim ticks, not drawn frames: same speed on a 144 Hz screen, frozen while paused
    const dt = s.tick > this.lastTick ? Math.min(6, s.tick - this.lastTick) : 0;
    this.lastTick = s.tick;
    for (let k = 0; k < dt; k++) {
      this.trauma = Math.max(0, this.trauma - 0.022);
      if (this.flashT > 0) this.flashT--;
      for (const f of this.feel) {
        if (f.land > 0) f.land--;
        if (f.lift > 0) f.lift--;
        if (f.flash > 0) f.flash--;
      }
      for (let i = this.motes.length - 1; i >= 0; i--) {
        const m = this.motes[i];
        m.x += m.vx;
        m.y += m.vy;
        m.vy += m.g;
        m.vx *= 0.94;
        m.vy *= 0.96;
        if (--m.life <= 0) this.motes.splice(i, 1);
      }
      // a diving Matriarch leaves afterimages along her line: the dive reads as a strike, not a teleport
      s.players.forEach((p, i) => {
        const sp = this.players[i];
        if (p.form !== 'matriarch' || p.dive <= 0 || !sp?.visible || calm) return;
        const gh = new Sprite(sp.texture);
        gh.anchor.copyFrom(sp.anchor);
        gh.scale.copyFrom(sp.scale);
        gh.position.copyFrom(sp.position);
        gh.tint = teamCol(p.team);
        gh.alpha = 0.4;
        gh.blendMode = 'add';
        this.fxLayer.addChild(gh);
        this.fx.push({ s: gh, life: 9, max: 9, vy: 0, grow: 0 });
      });
      for (const b of s.bolts)
        this.mote(
          px(b.x) - (b.vx / FP) * 0.5,
          px(b.y),
          (Math.random() - 0.5) * 0.6,
          (Math.random() - 0.5) * 0.6,
          0,
          12,
          2,
          teamCol(b.team),
          true,
        );
    }
    // moon crosses the sky during the lit half of the cycle
    const ph = (s.tick % t.darkCycle) / t.darkCycle;
    this.moon.visible = ph < 0.5;
    this.moon.position.set(-160 + ph * 2 * 2000, 60 + Math.pow(ph * 2 - 0.5, 2) * 500);

    s.kilns.forEach((k, i) =>
      this.setTex(this.kilns[i], `world.kiln_${k.owner < 0 ? 'neutral' : TEAM[k.owner]}_${k.type}`),
    );
    s.stones.forEach((k, i) => {
      this.setTex(this.stones[i], `world.moonstone_${k.owner < 0 ? 'neutral' : TEAM[k.owner]}`);
      // a lit stone glows in its team's colour, breathing slowly, with its team's crest over it, so who holds each
      // stone reads from across the room; it glows brighter while the constellation ring fills
      const glow = this.stoneGlow[i],
        crest = this.stoneCrest[i],
        lit = k.owner >= 0;
      glow.visible = lit;
      crest.visible = lit;
      if (!lit) return;
      const breathe = 0.5 + 0.5 * Math.sin((s.tick + i * 40) / 28),
        held = s.cTeam === k.owner ? 0.2 : 0;
      glow.tint = teamCol(k.owner);
      glow.alpha = Math.min(1, 0.8 + 0.2 * breathe + held);
      glow.scale.set(1.7 + 0.2 * breathe + held);
      this.setTex(crest, `ui.crest_${TEAM[k.owner]}`);
      crest.y = px(k.y) - 126 - 3 * breathe;
    });
    s.pods.forEach((k, i) => {
      this.setTex(this.pods[i], `world.seedpod_${Math.min(3, k.seeds)}`);
      // a seed just ripened: a small pop of seed-coloured sparks so it's noticed (only a whole, pickable seed is ever drawn)
      if (k.seeds > this.podSeeds[i] && !calm && dt > 0)
        for (let j = 0; j < 8; j++) {
          const a = (j / 8) * Math.PI * 2;
          this.mote(
            px(k.x),
            px(k.y) - 46,
            Math.cos(a) * 1.6,
            Math.sin(a) * 1.6 - 0.6,
            0.03,
            22,
            2,
            SEED_COL,
            true,
          );
        }
      this.podSeeds[i] = k.seeds;
    });
    // the hearth art has 16 sockets; with more seeds to fill, each socket stands for several (half lit = part full)
    for (const tm of [0, 1]) {
      const per = Math.max(1, socketsFor(w, s.players, tm) / this.sockets[tm].length),
        filled = s.hearth[tm] / per;
      this.sockets[tm].forEach((sd, i) => {
        sd.visible = i < Math.ceil(filled);
        sd.alpha = i < Math.floor(filled) ? 1 : 0.45;
      });
    }

    const bt = s.beetle;
    this.setTex(
      this.beetle,
      bt.rider >= 0 && bt.tugBy < 0 && (bt.steps >> 4) & 1 ? 'world.beetle_walk' : 'world.beetle_idle',
    );
    this.beetle.position.set(px(bt.x), 1040);
    const riderTeam = bt.rider >= 0 ? s.players[bt.rider].team : -1;
    this.beetle.scale.x = (riderTeam === 0 ? -1 : 1) * 0.9;

    const g = this.overlay;
    g.clear();
    const ring = (x: number, y: number, r: number, f: number, col: number) => {
      g.circle(x, y, r).stroke({ width: 6, color: 0x000000, alpha: 0.35 });
      // the arc must start a path of its own: a moveTo onto its first point (or Pixi's implicit one after stroke)
      // makes a zero-length segment, whose NaN normals mobile GPUs draw as a line from the origin; an empty or
      // NaN fraction does the same, so it draws nothing
      if (!(f > 0.002)) return;
      g.beginPath()
        .arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.min(1, f) * Math.PI * 2)
        .stroke({ width: 6, color: col });
    };
    // pods ripening: a thin, muted ring around the cup fills toward the next seed, timed from the pod's last pick.
    // It is a clock, never a seed: the seeds themselves only appear whole, glowing, once they can be picked
    {
      const regrow = regrowFor(w, s.players);
      s.pods.forEach((k) => {
        if (k.seeds >= t.podMax) return;
        const x = px(k.x),
          y = px(k.y) - 42,
          f = k.t / regrow;
        g.circle(x, y, 30).stroke({ width: 4, color: 0x02060c, alpha: 0.45 });
        if (f > 0.002)
          g.beginPath()
            .arc(x, y, 30, -Math.PI / 2, -Math.PI / 2 + Math.min(1, f) * Math.PI * 2)
            .stroke({ width: 3.5, color: 0xe4efdc, alpha: 0.9 });
      });
    }
    s.stones.forEach((st) => {
      if (st.progTeam >= 0 && st.prog > 0)
        ring(px(st.x), px(st.y) - 126, st.owner >= 0 ? 28 : 16, st.prog / t.stoneLight, teamCol(st.progTeam));
    }); // around the crest of a lit stone
    if (bt.tugBy >= 0)
      ring(px(bt.x), 1040 - 150, 18, 1 - bt.tugT / t.tugTicks, teamCol(s.players[bt.tugBy].team));
    for (const p of s.players)
      if (p.dep > 0 && p.alive)
        ring(px(p.x), px(p.y) - 56, 13, p.dep / depositTicksOf(this.world, p.form), SEED_COL);
    for (const p of s.players)
      if (p.kiln >= 0) {
        const k = s.kilns[p.kiln];
        ring(px(k.x), px(k.y) - 140, 16, 1 - p.kilnT / t.kilnTicks, teamCol(p.team));
      }
    if (s.cTeam >= 0)
      for (const st of s.stones)
        ring(px(st.x), px(st.y) - 50, 40, s.cT / holdFor(w, s.players, s.cTeam), teamCol(s.cTeam));
    // pings: a signal on the firefly itself (sparks circling it, a soft ripple) and a faint dashed thread from its
    // Matriarch, seen by its own team
    for (const p of s.players) {
      if (
        p.ping <= 0 ||
        !p.alive ||
        (viewerTeam >= 0 && viewerTeam !== p.team) ||
        !visibleTo(s, w, viewerTeam, p)
      )
        continue;
      const cx = px(p.x),
        cy = px(p.y) - px(dims(p.form)[1]) / 2,
        ph = (s.tick + p.slot * 7) / 60;
      // full strength for its first second, then it fades away over the rest of its life (7 s)
      const life = p.ping / w.tun.pingTicks,
        fade = Math.min(1, life * 1.15);
      const ripple = ((s.tick + p.slot * 11) % 50) / 50;
      g.circle(cx, cy, 16 + ripple * 26).stroke({
        width: 4,
        color: PING_COL,
        alpha: 0.9 * (1 - ripple) * fade,
      });
      g.circle(cx, cy, 22).stroke({ width: 2, color: PING_COL, alpha: 0.45 * fade });
      for (let k = 0; k < 3; k++) {
        const a = ph * Math.PI * 2 + (k * Math.PI * 2) / 3;
        g.circle(cx + Math.cos(a) * 22, cy + Math.sin(a) * 12 - 4, 3 + 1.5 * fade).fill({
          color: PING_COL,
          alpha: fade,
        });
      }
      // Shape cues: a white "!" speech bubble, so a ping never depends on telling gold from the lime seed glow
      if (options.cues) {
        const by = cy - px(dims(p.form)[1]) / 2 - 44,
          bx = cx;
        g.roundRect(bx - 14, by - 18, 28, 32, 10)
          .fill({ color: 0xffffff, alpha: 0.95 * fade })
          .stroke({ width: 3, color: 0x02060c, alpha: fade });
        g.poly([bx - 5, by + 13, bx + 5, by + 13, bx, by + 21]).fill({ color: 0xffffff, alpha: 0.95 * fade });
        g.roundRect(bx - 2.5, by - 12, 5, 14, 2.5).fill({ color: 0x02060c, alpha: fade });
        g.circle(bx, by + 7, 3).fill({ color: 0x02060c, alpha: fade });
      }
      const q = s.players.find((x) => x.team === p.team && x.form === 'matriarch');
      if (!q?.alive) continue;
      // dashes flow from her toward the caller, the short way round: across a wrapping edge the thread leaves one side
      // of the screen and comes back in on the other, so it is drawn again one map width (or height) over. A side
      // edge counts only where it is open: through a walled edge the thread goes straight across the map instead
      const qx = px(q.x),
        qy = px(q.y) - 15;
      let ex = qx + wdx(q.x, p.x) / FP;
      let ey = qy + wdy(w.map, q.y, p.y) / FP + (cy - px(p.y)) + 15;
      if (Math.abs(ex - cx) > 1) {
        const edge = ex < qx ? 0 : WIDTH / FP,
          yCross = qy + (ey - qy) * ((edge - qx) / (ex - qx));
        const row = Math.floor(yCross / (TILE / FP)),
          m = w.map;
        if (isSolid(tileAt(m, 0, row)) || isSolid(tileAt(m, m.width - 1, row))) {
          ex = cx;
          ey = cy;
        }
      }
      const len = Math.hypot(ex - qx, ey - qy);
      if (len < 60) continue;
      const ux = (ex - qx) / len,
        uy = (ey - qy) / len,
        off = (s.tick * 1.5) % 22,
        W = WIDTH / FP,
        H = HEIGHT / FP;
      const shx = [0, ...(ex < 0 ? [W] : ex > W ? [-W] : [])],
        shy = [0, ...(ey < 0 ? [H] : ey > H ? [-H] : [])];
      for (const ox of shx)
        for (const oy of shy) {
          for (let d = 24 + off; d < len - 24; d += 22)
            g.moveTo(ox + qx + ux * d, oy + qy + uy * d)
              .lineTo(ox + qx + ux * Math.min(d + 12, len - 24), oy + qy + uy * Math.min(d + 12, len - 24))
              .stroke({ width: 3.5, color: PING_COL, alpha: 0.65 * Math.max(0.5, fade), cap: 'round' });
        }
    }

    // players
    const dark = isDark(s, w);
    s.players.forEach((p, i) => {
      const sp = this.players[i],
        halo = this.halos[i];
      const visible = p.alive; // in a kiln too: upgrading is visible and hittable
      const seen = visibleTo(s, w, viewerTeam, p);
      sp.visible = visible && seen;
      halo.visible = sp.visible && (p.form === 'matriarch' || p.carrying || p.swift || dark);
      if (!sp.visible) return;
      const pr = this.prev[i] ?? p;
      const dx = wdx(pr.x, p.x);
      const ix = Math.abs(dx) > WIDTH / 4 ? p.x : pr.x + dx * alpha;
      const iy = Math.abs(p.y - pr.y) > 40 * FP ? p.y : pr.y + (p.y - pr.y) * alpha;
      const id = this.pose(p, s);
      this.setTex(sp, id);
      const m = this.meta.get(id)!;
      if (m.pivot && m.w && m.h) sp.anchor.set(m.pivot[0] / m.w, m.pivot[1] / m.h);
      const sc = m.worldScale ?? 0.8;
      // squash on landing, stretch on take-off: a few ticks each, about the feet so nobody sinks into the floor
      const f = this.feel[i];
      if (f) {
        if (p.onGround && !f.ground && f.vy > 3 * FP) {
          f.land = 8;
          if (!calm)
            for (let k = 0; k < 6; k++)
              this.mote(
                px(p.x) + (k - 2.5) * 5,
                px(p.y) - 2,
                (k - 2.5) * 0.6,
                -0.6 - (k % 2) * 0.5,
                0.05,
                16,
                2.5,
                0x9aa8b0,
              );
        }
        if (!p.onGround && f.ground && p.vy < 0) f.lift = 7;
        f.ground = p.onGround;
        f.vy = p.vy;
      }
      const sq =
        f && !calm ? (f.land > 0 ? (f.land / 8) * 0.2 : 0) - (f.lift > 0 ? (f.lift / 7) * 0.16 : 0) : 0;
      sp.scale.set(p.facing * sc * (1 + sq), sc * (1 - sq));
      const bob =
        !calm && p.onGround && p.vx !== 0 && p.form !== 'matriarch' ? -Math.abs(Math.sin(s.tick / 4)) * 2 : 0;
      sp.position.set((((ix / FP) % 1920) + 1920) % 1920, iy / FP + bob);
      // an Ember's 8-way thrust or shot tilts the body toward its aim, turning about its centre
      const aiming = (p.form === 'lance' && p.strike > 0) || (p.form === 'flare' && id.endsWith('_shoot'));
      const rot = aiming && p.aimY ? p.aimY * p.facing * (p.aimX ? Math.PI / 4 : Math.PI / 2) : 0;
      sp.rotation = rot;
      if (rot) {
        const c = px(dims(p.form)[1]) / 2;
        sp.x -= c * Math.sin(rot);
        sp.y += c * Math.cos(rot) - c;
      }
      // spawn shield: a blink, or with Reduce motion a steady see-through (no 7 Hz flicker)
      sp.alpha = p.shield > 0 ? (calm ? 0.55 : (s.tick >> 3) & 1 ? 0.4 : 0.9) : 1;
      // inside a kiln: glows warm while it transforms (and can still be hit); a striker that landed a hit flashes white
      sp.tint =
        f && f.flash > 0
          ? 0xffffff
          : p.tug
            ? 0xffd0d0
            : p.kiln >= 0
              ? calm || (s.tick >> 4) & 1
                ? 0xffe08a
                : 0xfff3d0
              : 0xffffff;
      if (f && f.flash > 0) ((sp.tint = 0xffffff), (sp.alpha = 1));
      halo.position.set(sp.x, sp.y - 16);
      halo.scale.set(p.carrying ? 0.6 : p.form === 'matriarch' ? 0.9 : 0.5);
      halo.tint = p.carrying ? SEED_COL : p.swift ? 0x5fe6ff : teamCol(p.team); // speed is cyan everywhere (wings, trails, halo)
    });
    // hats from the wardrobe (this screen's players): anchored to the head in the art of each pose (src/client/hats
    // below), so they follow its tilt, lift, facing and squash, sized to the head, and kept clear of the cues that sit
    // on a head: an Ember's plume, the Matriarch's crown and a carried seed
    s.players.forEach((player, slot) => {
      const place = this.hatPlace(player, slot, s);
      if (!place) return;
      const sway = calm ? 0 : Math.max(-0.15, Math.min(0.15, -player.vx / FP / 24));
      this.hat(g, place.hat, place.x, place.y, place.scale, place.rotation + sway, player.facing);
    });
    // team emblems ride on each firefly's back: moon for Dusk, sun for Dawn
    s.players.forEach((p, i) => {
      const em = this.emblems[i],
        sp = this.players[i];
      em.visible = options.emblems && sp.visible;
      if (!em.visible) return;
      const [hw, h] = dims(p.form);
      em.position.set(sp.x - p.facing * px(hw) * 0.7, sp.y - px(h) * 0.62);
      em.scale.set(p.form === 'matriarch' ? 0.13 : 0.1);
    });
    // aim arrows: a player dragging to aim (phone) or holding the right stick shows where the attack will go, to everyone
    s.players.forEach((p, i) => {
      const sp = this.players[i];
      if (
        !sp?.visible ||
        !(p.prev & AIM) ||
        p.kiln >= 0 ||
        !(p.form === 'matriarch' || p.form === 'lance' || p.form === 'flare')
      )
        return;
      const [ax, ay] = aimOf(p.prev & AIM, p.facing);
      const n = ax && ay ? Math.SQRT1_2 : 1,
        ux = ax * n,
        uy = ay * n;
      const cx = sp.x,
        cy = sp.y - px(dims(p.form)[1]) / 2,
        r0 = 34,
        r1 = 74;
      const tip = [cx + ux * (r1 + 14), cy + uy * (r1 + 14)],
        vx = -uy * 11,
        vy = ux * 11;
      g.moveTo(cx + ux * r0, cy + uy * r0)
        .lineTo(cx + ux * r1, cy + uy * r1)
        .stroke({ width: 6, color: 0xffffff, alpha: 0.85, cap: 'round' });
      g.poly([tip[0], tip[1], cx + ux * r1 + vx, cy + uy * r1 + vy, cx + ux * r1 - vx, cy + uy * r1 - vy])
        .fill({ color: teamCol(p.team) })
        .stroke({ width: 3, color: 0xffffff });
    });
    for (const i of this.locals) {
      const sp = this.players[i],
        p = s.players[i];
      if (!sp?.visible) continue;
      const bob = calm ? 0 : Math.abs(Math.sin(s.tick / 12)) * 6;
      // the marker floats over the head, and over the hat when there is one, so it never covers the hat
      const place = this.hatPlace(p, i, s);
      const overHat = place ? place.y - HAT_HEIGHT * place.scale - MARKER_GAP : Infinity;
      const top = Math.min(sp.y - px(dims(p.form)[1]) - 26, overHat) - bob;
      g.poly([sp.x - 11, top - 14, sp.x + 11, top - 14, sp.x, top])
        .fill({ color: teamCol(p.team) })
        .stroke({ width: 3, color: 0xffffff });
    }

    if (this.guide) {
      const gx = this.guide.x,
        gy = this.guide.y - 70 - (calm ? 0 : Math.abs(Math.sin(s.tick / 9)) * 12);
      g.poly([gx - 20, gy - 26, gx + 20, gy - 26, gx, gy])
        .fill({ color: SEED_COL })
        .stroke({ width: 4, color: 0x02060c });
      g.circle(this.guide.x, this.guide.y - 30, 34 + (calm ? 0 : s.tick % 40)).stroke({
        width: 3,
        color: SEED_COL,
        alpha: calm ? 0.5 : 1 - (s.tick % 40) / 40,
      });
    }
    // at the beetle, tell this screen's players that holding Down boards it (or tugs an enemy rider off)
    let tip: { act: 'ride' | 'tug'; team: number } | null = null;
    for (const i of this.locals) {
      const a = beetleAction(s, w, s.players[i], 100 * FP);
      if (a) {
        tip = { act: a, team: s.players[i].team };
        break;
      }
    }
    this.beetleTip.visible = !!tip;
    if (tip) {
      const bx = px(bt.x),
        by = 1040 - 128 - (calm ? 0 : Math.abs(Math.sin(s.tick / 10)) * 6);
      const text = translate(tip.act === 'ride' ? 'beetle.ride' : 'beetle.tug');
      if (this.beetleTip.text !== text) this.beetleTip.text = text;
      this.beetleTip.style.fill = teamCol(tip.team);
      this.beetleTip.position.set(bx, by - 18);
      g.poly([bx - 12, by - 12, bx + 12, by - 12, bx, by + 2])
        .fill({ color: teamCol(tip.team) })
        .stroke({ width: 3, color: 0xffffff });
    }

    // name tags: drawn over the darkness so a couch crowd can always find themselves
    s.players.forEach((p, i) => {
      const name = this.labels[i];
      let tag = this.tags[i];
      if (!name) {
        if (tag) tag.visible = false;
        return;
      }
      if (!tag) {
        tag = new Text({
          text: '',
          style: {
            fontFamily: TEXT_FONT,
            fontWeight: '700',
            fontSize: 26,
            fill: teamCol(p.team),
            stroke: { color: 0x02060c, width: 6, join: 'round' },
          },
        });
        tag.anchor.set(0.5, 1);
        this.tagLayer.addChild(tag);
        this.tags[i] = tag;
      }
      if (tag.text !== name) tag.text = name;
      const col = teamCol(p.team);
      if ((tag as unknown as { col?: number }).col !== col) {
        tag.style.fill = col;
        (tag as unknown as { col?: number }).col = col;
      }
      const sp = this.players[i];
      tag.visible = !!sp?.visible;
      if (tag.visible) tag.position.set(sp.x, sp.y - px(dims(p.form)[1]) - 22);
    });

    // bolts & loose seeds (pooled)
    this.pool(this.bolts, s.bolts.length, (i) => this.spr(`fx.flare_bolt_${TEAM[s.bolts[i].team]}`));
    s.bolts.forEach((b, i) => {
      const sp = this.bolts[i];
      this.setTex(sp, `fx.flare_bolt_${TEAM[b.team]}`);
      sp.anchor.set(0.8, 0.5);
      sp.position.set(px(b.x), px(b.y));
      sp.rotation = Math.atan2(b.vy, b.vx);
    });
    this.pool(this.loose, s.loose.length, () => this.spr('world.glowseed', 1.2));
    s.loose.forEach((sd, i) => {
      const sp = this.loose[i];
      sp.anchor.set(0.5, 1);
      sp.position.set(px(sd.x), px(sd.y));
    });

    // fx
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      for (let k = 0; k < dt && f.life > 0; k++) {
        f.life--;
        f.s.y += f.vy;
        f.s.scale.set(
          f.s.scale.x + f.grow * Math.sign(f.s.scale.x),
          f.s.scale.y + Math.abs(f.grow) * Math.sign(f.s.scale.y),
        );
      }
      f.s.alpha = Math.min(f.s.alpha, Math.min(1, f.life / (f.max * 0.6)));
      if (f.life <= 0) {
        f.s.destroy();
        this.fx.splice(i, 1);
      }
    }
    const mg = this.moteG;
    mg.clear();
    for (const m of this.motes)
      mg.circle(m.x, m.y, m.r * (0.5 + (0.5 * m.life) / m.max)).fill({
        color: m.col,
        alpha: Math.min(1, (m.life / m.max) * 1.4),
      });

    // darkness
    const d = this.dark;
    d.clear();
    const edge = Math.min(1, Math.abs(ph - 0.5) * 30, Math.abs(ph - 1) * 30, ph * 30);
    const a = (dark ? 0.42 : 0) * (dark ? Math.min(1, edge) : 1);
    if (a > 0) d.rect(0, 0, 1920, 1080).fill({ color: 0x02060c, alpha: a });

    // screen shake (Options: strength; off with Reduce motion) and a soft white flash on the biggest moments
    const amt = calm ? 0 : options.shake * this.trauma * this.trauma;
    const now = performance.now() / 1000;
    this.root.position.set(
      amt * 22 * Math.sin(now * 61.3 + 1.7) * Math.sin(now * 23.1),
      amt * 18 * Math.sin(now * 53.9) * Math.cos(now * 29.7 + 0.4),
    );
    const fl = this.flashG;
    fl.clear();
    if (this.flashT > 0 && !calm)
      fl.rect(-40, -40, 2000, 1160).fill({ color: 0xffffff, alpha: (0.16 * this.flashT) / 10 });

    // debug: hitboxes
    const dg = this.debugG;
    dg.clear();
    if (this.debug) {
      for (const p of s.players) {
        if (!p.alive) continue;
        const [hw, h] = dims(p.form);
        dg.rect(px(p.x - hw), px(p.y - h), px(hw * 2), px(h)).stroke({ width: 2, color: teamCol(p.team) });
        if (p.form === 'lance' && p.strike > 0) {
          const [lx, ly, lw, lh] = lanceBoxOf(w, p.form, p.x, p.y, p.aimX, p.aimY);
          dg.rect(px(lx - lw), px(ly - lh), px(lw * 2), px(lh)).stroke({ width: 2, color: 0xff3355 });
        }
      }
      // bolts: the box the sim tests (half-width 8, height 10, centred on the bolt: sim.ts Z.bolt)
      for (const b of s.bolts)
        dg.rect(px(b.x) - 8, px(b.y) - 5, 16, 10).stroke({ width: 2, color: 0xff3355 });
      for (let c = 0; c <= 48; c++)
        dg.moveTo(c * 40, 0)
          .lineTo(c * 40, 1080)
          .stroke({ width: 1, color: 0xffffff, alpha: 0.06 });
      void TILE;
    }
    this.app.render();
  }

  private pool(arr: Sprite[], n: number, make: (i: number) => Sprite) {
    while (arr.length < n) {
      const s = make(arr.length);
      this.dynamic.addChild(s);
      arr.push(s);
    }
    arr.forEach((s, i) => {
      s.visible = i < n;
    });
  }

  /**
   * Where slot `slot`'s hat sits this frame: its brim's centre on screen, its scale and its rotation (without the
   * sway of running). Null when the firefly wears none, is not drawn, or its pose has no pivot.
   */
  private hatPlace(
    player: Player,
    slot: number,
    s: State,
  ): { hat: string; x: number; y: number; scale: number; rotation: number } | null {
    const hat = this.cosmetics[slot]?.hat;
    const sprite = this.players[slot];
    if (!hat || hat === 'none' || !sprite?.visible) return null;
    const id = this.pose(player, s);
    const pivot = this.meta.get(id)?.pivot;
    if (!pivot) return null;
    const anchor = hatAnchor(id);
    const localX = (anchor.x - pivot[0]) * sprite.scale.x;
    const localY = (anchor.y - pivot[1]) * sprite.scale.y;
    const cos = Math.cos(sprite.rotation);
    const sin = Math.sin(sprite.rotation);
    return {
      hat,
      x: sprite.x + localX * cos - localY * sin,
      y: sprite.y + localX * sin + localY * cos,
      scale: anchor.k * Math.abs(sprite.scale.y),
      rotation: sprite.rotation + player.facing * anchor.r,
    };
  }

  /**
   * A standing firefly of `team` and `role` wearing `hat`, as a PNG data URL for the wardrobe: the same art and
   * the same hat drawing as in a match. '' until the character art has loaded.
   */
  hatPreview(hat: string, team: number, role: 'glimmer' | 'matriarch'): string {
    const id = `characters.${TEAM[team]}.${role}_idle`;
    const art = this.meta.get(id);
    if (!this.tex.has(id) || !art?.pivot || !art.w || !art.h) return '';
    const figure = new Container();
    const sprite = this.spr(id, PREVIEW_SCALE);
    // the sprite's anchor is its pivot, so this puts the art's top-left corner under the room kept for a tall hat
    sprite.position.set(art.pivot[0] * PREVIEW_SCALE, PREVIEW_HEADROOM + art.pivot[1] * PREVIEW_SCALE);
    figure.addChild(sprite);
    if (hat !== 'none') {
      const anchor = hatAnchor(id);
      const drawing = new Graphics();
      this.hat(
        drawing,
        hat,
        sprite.x + (anchor.x - art.pivot[0]) * PREVIEW_SCALE,
        sprite.y + (anchor.y - art.pivot[1]) * PREVIEW_SCALE,
        anchor.k * PREVIEW_SCALE,
        anchor.r,
      );
      figure.addChild(drawing);
    }
    const canvas = this.app.renderer.extract.canvas({
      target: figure,
      frame: new Rectangle(0, 0, art.w * PREVIEW_SCALE, PREVIEW_HEADROOM + art.h * PREVIEW_SCALE),
      resolution: 2,
    });
    figure.destroy({ children: true });
    return canvas.toDataURL?.() ?? '';
  }

  private pose(p: Player, s: State): string {
    const team = TEAM[p.team];
    const moving = p.onGround && p.vx !== 0;
    const step = (s.tick >> 3) & 1;
    switch (p.form) {
      case 'matriarch': {
        const pose =
          p.dive > 0 ? 'dive' : p.shield > 60 ? 'hurt' : !p.onGround && (p.vy < 0 || step) ? 'flap' : 'idle';
        return `characters.${team}.matriarch_${pose}`;
      }
      case 'gossamer':
        return `characters.${team}.gossamer_${p.carrying ? 'carry' : 'run'}`;
      case 'lance':
        return `characters.${team}.ember_lance${p.swift ? '_swift' : ''}_${p.strike > 0 ? 'strike' : !p.onGround ? 'fly' : 'idle'}`;
      case 'flare':
        return `characters.${team}.ember_flare${p.swift ? '_swift' : ''}_${p.recharge > this.world.tun.fRecharge - 10 ? 'shoot' : !p.onGround ? 'fly' : 'idle'}`;
      default:
        return `characters.${team}.glimmer_${p.carrying ? 'carry' : p.riding ? 'idle' : !p.onGround ? 'jump' : moving && step ? 'run' : 'idle'}`;
    }
  }
}
