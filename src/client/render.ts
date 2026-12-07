// PixiJS renderer. Reads State only (AGENTS.md §3): never writes it.
import { Application, Assets, Container, Sprite, Graphics, Texture, Text } from 'pixi.js';
import { State, Player, Ev, TEAM, isDark, visibleTo, dims, lanceBoxOf, depositTicksOf, aimOf, beetleAction } from '../sim/sim';
import { AIM } from '../sim/bits';
import { World, FP, TILE, WIDTH, HEIGHT, wdx, wdy } from '../sim/world';

export interface Asset { id: string; path: string; kind: string; w?: number; h?: number; pivot?: [number, number]; worldScale?: number; group?: string; desc?: string; team?: string }

const px = (v: number) => v / FP;
const TEAM_COL = [0x9a82ff, 0xffa04a];
const PING_COL = 0xffd54a;
const SEED_COL = 0xc8ff3c;

interface Fx { s: Sprite; life: number; max: number; vy: number; grow: number }

export class Renderer {
  app = new Application();
  private tex = new Map<string, Texture>();
  private meta = new Map<string, Asset>();
  private root = new Container();
  private world!: World;
  private moon!: Sprite;
  private kilns: Sprite[] = []; private stones: Sprite[] = []; private pods: Sprite[] = [];
  /** a lit moonstone's team glow behind it and its team crest above it (moon or sun: not colour alone, AGENTS.md §9) */
  private stoneGlow: Sprite[] = []; private stoneCrest: Sprite[] = [];
  private beetleTip!: Text;
  private sockets: Sprite[][] = [[], []];
  private beetle!: Sprite;
  private players: Sprite[] = [];
  private halos: Sprite[] = [];
  private bolts: Sprite[] = []; private loose: Sprite[] = [];
  private fx: Fx[] = [];
  private dynamic = new Container(); private fxLayer = new Container();
  private overlay = new Graphics(); private dark = new Graphics(); private debugG = new Graphics();
  private prev: { x: number; y: number }[] = [];
  debug = false;
  /** slots controlled on this device: marked with an arrow */
  locals: number[] = [];
  /** name tags over fireflies (party mode: who holds which phone), by slot */
  labels: (string | null)[] = [];
  private tags: Text[] = [];
  private tagLayer = new Container();

  async init(el: HTMLElement, assets: Asset[], base: string, onProgress: (f: number) => void) {
    await this.app.init({ width: 1920, height: 1080, background: '#07101e', antialias: true, autoStart: false, sharedTicker: false });
    this.app.canvas.id = 'stage';
    el.appendChild(this.app.canvas);
    const svgs = assets.filter((a) => a.kind === 'svg' && a.group !== 'maps');
    let done = 0;
    await Promise.all(svgs.map(async (a) => {
      const t = await Assets.load<Texture>({ alias: a.id, src: base + a.path, data: { resolution: a.group === 'characters' || a.group === 'fx' ? 2 : 1 } });
      this.tex.set(a.id, t); this.meta.set(a.id, a);
      onProgress(++done / svgs.length);
    }));
    this.app.stage.addChild(this.root);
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
  private setTex(s: Sprite, id: string) { const t = this.tex.get(id); if (t && s.texture !== t) s.texture = t; }

  /** Build the static scene for a match. */
  setup(w: World, s: State) {
    this.world = w;
    this.root.removeChildren();
    this.kilns = []; this.stones = []; this.stoneGlow = []; this.stoneCrest = []; this.pods = []; this.sockets = [[], []]; this.players = []; this.halos = []; this.bolts = []; this.loose = []; this.fx = [];
    this.dynamic = new Container(); this.fxLayer = new Container();
    const bg = new Container();
    bg.addChild(this.spr('bg.sky'));
    this.moon = this.spr('bg.moon', 0.9); bg.addChild(this.moon);
    const trees = this.spr('bg.far_trees'); trees.y = 540; bg.addChild(trees);
    this.root.addChild(bg);

    const tiles = new Container();
    const m = w.map, theme = m.theme;
    const at = (r: number, c: number) => m.tiles[r]?.[((c % m.width) + m.width) % m.width] ?? '.';
    // decoration only (never read by the sim): a fixed per-tile hash picks where vines hang, so every client agrees
    const hash = (r: number, c: number) => ((r * 73856093) ^ (c * 19349663)) >>> 0;
    const vine = (r: number, c: number, len: number) => { for (let k = 0; k < len && at(r + k, c) === '.'; k++) { const v = this.spr('world.tile_vine'); v.position.set(c * 40, (r + k) * 40); v.alpha = 0.85 - k * 0.2; tiles.addChild(v); } };
    m.tiles.forEach((row, r) => [...row].forEach((ch, c) => {
      if (ch === '#') {
        // Rootfall is inside a tree: stone that is not a walking surface shows as bark
        const top = r === 0 || at(r - 1, c) !== '#';
        const t = this.spr(theme === 'roots' && !top ? 'world.tile_bark' : top ? 'world.tile_stone_top' : 'world.tile_stone');
        t.position.set(c * 40, r * 40); tiles.addChild(t);
        if (theme && at(r + 1, c) === '.' && hash(r, c) % 5 === 0) vine(r + 1, c, 1 + (hash(r, c) >> 4) % 2);
      }
      if (ch === '=') {
        const t = this.spr('world.tile_branch'); t.position.set(c * 40, r * 40); tiles.addChild(t);
        if (theme === 'roots' && at(r + 1, c) === '.' && hash(r, c) % 4 === 0) vine(r + 1, c, 1 + (hash(r, c) >> 4) % 3);
      }
      if (ch === '^') { const t = this.spr('world.tile_mushroom'); t.position.set(c * 40, r * 40); tiles.addChild(t); }
    }));
    // a gap in the floor of a vertically wrapping map: mist pours out of it, and down from the top edge above it
    if (m.wrapY) {
      const last = m.tiles[m.height - 1];
      for (let c = 0; c < m.width; c++) {
        if (last[c] !== '.' || (c > 0 && last[c - 1] === '.')) continue;
        let n = 0; while (c + n < m.width && last[c + n] === '.') n++;
        const cx = (c + n / 2) * 40, sx = (n * 40) / 80 * 1.25;
        const lo = this.spr('world.wrap_mist'); lo.position.set(cx, 1080); lo.scale.set(sx, 1); tiles.addChild(lo);
        const hi = this.spr('world.wrap_mist'); hi.position.set(cx, 0); hi.scale.set(sx, -1); tiles.addChild(hi);
      }
    }
    this.root.addChild(tiles);

    const objs = new Container();
    for (const o of w.map.objects) {
      if (o.type === 'lantern_post') { const l = this.spr('world.lantern_post'); l.position.set(o.x, o.y); objs.addChild(l); }
      if (o.type === 'beetle_gate') { const g = this.spr(`world.beetle_gate_${o.team}`); g.position.set(o.x, o.y); if (o.team === 'dawn') g.scale.x = -1; objs.addChild(g); }
      if (o.type === 'hearth') {
        const t = o.team === 'dusk' ? 0 : 1;
        const h = this.spr(`world.hearth_${o.team}`); h.position.set(o.x, o.y); objs.addChild(h);
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
          const sd = this.spr('world.glowseed', 1.05); sd.anchor.set(0.5); sd.position.set(o.x - 120 + 60 + i * 40, o.y - 200 + 74 + j * 32); sd.visible = false;
          objs.addChild(sd); this.sockets[t].push(sd);
        }
      }
    }
    s.kilns.forEach((k) => { const sp = this.spr(`world.kiln_neutral_${k.type}`); sp.position.set(px(k.x), px(k.y)); objs.addChild(sp); this.kilns.push(sp); });
    s.stones.forEach((k) => {
      const glow = this.spr('fx.glow_halo'); glow.anchor.set(0.5); glow.position.set(px(k.x), px(k.y) - 50); glow.blendMode = 'add'; glow.visible = false;
      const sp = this.spr('world.moonstone_neutral'); sp.position.set(px(k.x), px(k.y));
      const crest = this.spr('ui.crest_dusk', 0.32); crest.anchor.set(0.5); crest.position.set(px(k.x), px(k.y) - 126); crest.visible = false;
      objs.addChild(glow, sp, crest); this.stoneGlow.push(glow); this.stones.push(sp); this.stoneCrest.push(crest);
    });
    s.pods.forEach((k) => { const sp = this.spr('world.seedpod_1'); sp.position.set(px(k.x), px(k.y)); objs.addChild(sp); this.pods.push(sp); });
    this.root.addChild(objs);

    this.beetle = this.spr('world.beetle_idle', 0.9);
    this.dynamic.addChild(this.beetle);
    for (const p of s.players) {
      const halo = this.spr('fx.glow_halo', 0.7); halo.anchor.set(0.5); halo.tint = TEAM_COL[p.team]; halo.alpha = 0.35; halo.visible = false;
      this.dynamic.addChild(halo); this.halos.push(halo);
      const sp = this.spr(`characters.${TEAM[p.team]}.${p.role === 'matriarch' ? 'matriarch_idle' : 'glimmer_idle'}`);
      this.dynamic.addChild(sp); this.players.push(sp);
    }
    const frame = this.spr('bg.leaf_frame'); frame.alpha = 0.85; this.root.addChild(frame);
    this.root.addChild(this.dynamic, this.overlay, this.fxLayer);
    this.tags = []; this.tagLayer = new Container();
    this.beetleTip = new Text({ text: '', style: { fontFamily: 'Fredoka, Trebuchet MS, sans-serif', fontWeight: '700', fontSize: 24, fill: 0xffffff, stroke: { color: 0x02060c, width: 6, join: 'round' } } });
    this.beetleTip.anchor.set(0.5, 1); this.beetleTip.visible = false; this.tagLayer.addChild(this.beetleTip);
    this.root.addChild(this.dark, this.tagLayer, this.debugG);
    this.capture(s);
  }

  /** Call before each sim step so frames can interpolate between ticks. */
  capture(s: State) { this.prev = s.players.map((p) => ({ x: p.x, y: p.y })); }

  events(evs: Ev[], s: State) {
    for (const e of evs) {
      const at = (slot: number) => s.players[slot];
      if (e.e === 'kill') {
        this.burst('fx.hit_burst', e.x as number, (e.y as number) - 14, 18, 0.9, 0.02);
        this.burst('fx.death_puff', e.x as number, (e.y as number) - 14, 34, 1, 0.015, -0.4);
      } else if (e.e === 'transform') { const p = at(e.slot as number); this.burst(`fx.transform_burst_${TEAM[p.team]}`, px(p.x), px(p.y) - 16, 26, 0.6, 0.04); }
      else if (e.e === 'deposit') { const p = at(e.slot as number); this.burst('fx.deposit_ring', px(p.x), px(p.y) - 14, 24, 0.8, 0.05); }
      else if (e.e === 'stone_lit') { const st = s.stones[e.stone as number]; for (let i = 0; i < 6; i++) this.burst('fx.spark', px(st.x) + (i - 2.5) * 14, px(st.y) - 60 - (i % 2) * 20, 30, 1, 0.01, -0.8); }
      else if (e.e === 'clash' || e.e === 'block') { const p = at((e.a ?? e.slot) as number); this.burst('fx.spark', px(p.x), px(p.y) - 16, 16, 1.4, 0.03); }
      else if (e.e === 'kiln_claimed') { const k = s.kilns[e.kiln as number]; this.burst(`fx.transform_burst_${e.team}`, px(k.x), px(k.y) - 90, 22, 0.5, 0.03); }
      else if (e.e === 'wick_lost') { const t = e.team === 'dusk' ? 0 : 1; const p = s.players.find((q) => q.team === t && q.role === 'matriarch'); if (p) this.burst('fx.wick_smoke', px(p.x), px(p.y) - 30, 50, 2, 0.01, -1); }
    }
  }

  private burst(id: string, x: number, y: number, life: number, scale: number, grow: number, vy = 0) {
    const s = this.spr(id, scale); s.anchor.set(0.5); s.position.set(x, y);
    this.fxLayer.addChild(s);
    this.fx.push({ s, life, max: life, vy, grow });
  }

  draw(s: State, alpha: number, viewerTeam: number) {
    const w = this.world, t = w.tun;
    // moon crosses the sky during the lit half of the cycle
    const ph = (s.tick % t.darkCycle) / t.darkCycle;
    this.moon.visible = ph < 0.5;
    this.moon.position.set(-160 + ph * 2 * 2000, 60 + Math.pow(ph * 2 - 0.5, 2) * 500);

    s.kilns.forEach((k, i) => this.setTex(this.kilns[i], `world.kiln_${k.owner < 0 ? 'neutral' : TEAM[k.owner]}_${k.type}`));
    s.stones.forEach((k, i) => {
      this.setTex(this.stones[i], `world.moonstone_${k.owner < 0 ? 'neutral' : TEAM[k.owner]}`);
      // a lit stone glows in its team's colour, breathing slowly, with its team's crest over it, so who holds each
      // stone reads from across the room; it glows brighter while the constellation ring fills
      const glow = this.stoneGlow[i], crest = this.stoneCrest[i], lit = k.owner >= 0;
      glow.visible = lit; crest.visible = lit;
      if (!lit) return;
      const breathe = 0.5 + 0.5 * Math.sin((s.tick + i * 40) / 28), held = s.cTeam === k.owner ? 0.2 : 0;
      glow.tint = TEAM_COL[k.owner]; glow.alpha = Math.min(1, 0.8 + 0.2 * breathe + held); glow.scale.set(1.7 + 0.2 * breathe + held);
      this.setTex(crest, `ui.crest_${TEAM[k.owner]}`);
      crest.y = px(k.y) - 126 - 3 * breathe;
    });
    s.pods.forEach((k, i) => this.setTex(this.pods[i], `world.seedpod_${Math.min(3, k.seeds)}`));
    // the hearth art has 16 sockets; with more seeds to fill, each socket stands for several (half lit = part full)
    for (const tm of [0, 1]) {
      const per = Math.max(1, t.sockets / this.sockets[tm].length), filled = s.hearth[tm] / per;
      this.sockets[tm].forEach((sd, i) => { sd.visible = i < Math.ceil(filled); sd.alpha = i < Math.floor(filled) ? 1 : 0.45; });
    }

    const bt = s.beetle;
    this.setTex(this.beetle, bt.rider >= 0 && bt.tugBy < 0 && (bt.steps >> 4) & 1 ? 'world.beetle_walk' : 'world.beetle_idle');
    this.beetle.position.set(px(bt.x), 1040);
    const riderTeam = bt.rider >= 0 ? s.players[bt.rider].team : -1;
    this.beetle.scale.x = (riderTeam === 0 ? -1 : 1) * 0.9;

    const g = this.overlay; g.clear();
    const ring = (x: number, y: number, r: number, f: number, col: number) => {
      g.circle(x, y, r).stroke({ width: 6, color: 0x000000, alpha: 0.35 });
      g.moveTo(x, y - r).arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2).stroke({ width: 6, color: col });
    };
    s.stones.forEach((st) => { if (st.progTeam >= 0 && st.prog > 0) ring(px(st.x), px(st.y) - 126, st.owner >= 0 ? 28 : 16, st.prog / t.stoneLight, TEAM_COL[st.progTeam]); }); // around the crest of a lit stone
    if (bt.tugBy >= 0) ring(px(bt.x), 1040 - 150, 18, 1 - bt.tugT / t.tugTicks, TEAM_COL[s.players[bt.tugBy].team]);
    for (const p of s.players) if (p.dep > 0 && p.alive) ring(px(p.x), px(p.y) - 56, 13, p.dep / depositTicksOf(this.world, p.form), SEED_COL);
    for (const p of s.players) if (p.kiln >= 0) { const k = s.kilns[p.kiln]; ring(px(k.x), px(k.y) - 140, 16, 1 - p.kilnT / t.kilnTicks, TEAM_COL[p.team]); }
    if (s.cTeam >= 0) for (const st of s.stones) ring(px(st.x), px(st.y) - 50, 40, s.cT / t.stoneHold, TEAM_COL[s.cTeam]);
    // pings: a signal on the firefly itself (sparks circling it, a soft ripple) and a faint dashed thread from its
    // Matriarch, seen by its own team
    for (const p of s.players) {
      if (p.ping <= 0 || !p.alive || (viewerTeam >= 0 && viewerTeam !== p.team) || !visibleTo(s, w, viewerTeam, p)) continue;
      const cx = px(p.x), cy = px(p.y) - px(dims(p.form)[1]) / 2, ph = (s.tick + p.slot * 7) / 60;
      // full strength for its first second, then it fades away over the rest of its life (7 s)
      const life = p.ping / w.tun.pingTicks, fade = Math.min(1, life * 1.15);
      const ripple = (s.tick + p.slot * 11) % 50 / 50;
      g.circle(cx, cy, 16 + ripple * 26).stroke({ width: 4, color: PING_COL, alpha: 0.9 * (1 - ripple) * fade });
      g.circle(cx, cy, 22).stroke({ width: 2, color: PING_COL, alpha: 0.45 * fade });
      for (let k = 0; k < 3; k++) {
        const a = ph * Math.PI * 2 + (k * Math.PI * 2) / 3;
        g.circle(cx + Math.cos(a) * 22, cy + Math.sin(a) * 12 - 4, 3 + 1.5 * fade).fill({ color: PING_COL, alpha: fade });
      }
      const q = s.players.find((x) => x.team === p.team && x.form === 'matriarch');
      if (!q?.alive) continue;
      // dashes flow from her toward the caller, the short way round: across a wrapping edge the thread leaves one side
      // of the screen and comes back in on the other, so it is drawn again one map width (or height) over
      const qx = px(q.x), qy = px(q.y) - 15;
      const ex = qx + wdx(q.x, p.x) / FP, ey = qy + wdy(w.map, q.y, p.y) / FP + (cy - px(p.y)) + 15, len = Math.hypot(ex - qx, ey - qy);
      if (len < 60) continue;
      const ux = (ex - qx) / len, uy = (ey - qy) / len, off = (s.tick * 1.5) % 22, W = WIDTH / FP, H = HEIGHT / FP;
      const shx = [0, ...(ex < 0 ? [W] : ex > W ? [-W] : [])], shy = [0, ...(ey < 0 ? [H] : ey > H ? [-H] : [])];
      for (const ox of shx) for (const oy of shy) {
        for (let d = 24 + off; d < len - 24; d += 22) g.moveTo(ox + qx + ux * d, oy + qy + uy * d).lineTo(ox + qx + ux * Math.min(d + 12, len - 24), oy + qy + uy * Math.min(d + 12, len - 24)).stroke({ width: 3.5, color: PING_COL, alpha: 0.65 * Math.max(0.5, fade), cap: 'round' });
      }
    }

    // players
    const dark = isDark(s, w);
    s.players.forEach((p, i) => {
      const sp = this.players[i], halo = this.halos[i];
      const visible = p.alive; // in a kiln too: upgrading is visible and hittable
      const seen = visibleTo(s, w, viewerTeam, p);
      sp.visible = visible && seen; halo.visible = sp.visible && (p.form === 'matriarch' || p.carrying || p.swift || dark);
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
      sp.scale.set(p.facing * sc, sc);
      const bob = p.onGround && p.vx !== 0 && p.form !== 'matriarch' ? -Math.abs(Math.sin(s.tick / 4)) * 2 : 0;
      sp.position.set(((ix / FP) % 1920 + 1920) % 1920, iy / FP + bob);
      // an Ember's 8-way thrust or shot tilts the body toward its aim, turning about its centre
      const aiming = (p.form === 'lance' && p.strike > 0) || (p.form === 'flare' && id.endsWith('_shoot'));
      const rot = aiming && p.aimY ? p.aimY * p.facing * (p.aimX ? Math.PI / 4 : Math.PI / 2) : 0;
      sp.rotation = rot;
      if (rot) { const c = px(dims(p.form)[1]) / 2; sp.x -= c * Math.sin(rot); sp.y += c * Math.cos(rot) - c; }
      sp.alpha = p.shield > 0 ? (s.tick >> 2) & 1 ? 0.35 : 0.9 : 1;
      // inside a kiln: flickers warm while it transforms (and can still be hit)
      sp.tint = p.tug ? 0xffd0d0 : p.kiln >= 0 ? ((s.tick >> 3) & 1 ? 0xffe08a : 0xffffff) : 0xffffff;
      halo.position.set(sp.x, sp.y - 16);
      halo.scale.set(p.carrying ? 0.6 : p.form === 'matriarch' ? 0.9 : 0.5);
      halo.tint = p.carrying ? SEED_COL : p.swift ? 0x5fe6ff : TEAM_COL[p.team]; // speed is cyan everywhere (wings, trails, halo)
    });
    // aim arrows: a player dragging to aim (phone) or holding the right stick shows where the attack will go, to everyone
    s.players.forEach((p, i) => {
      const sp = this.players[i];
      if (!sp?.visible || !(p.prev & AIM) || p.kiln >= 0 || !(p.form === 'matriarch' || p.form === 'lance' || p.form === 'flare')) return;
      const [ax, ay] = aimOf(p.prev & AIM, p.facing);
      const n = ax && ay ? Math.SQRT1_2 : 1, ux = ax * n, uy = ay * n;
      const cx = sp.x, cy = sp.y - px(dims(p.form)[1]) / 2, r0 = 34, r1 = 74;
      const tip = [cx + ux * (r1 + 14), cy + uy * (r1 + 14)], vx = -uy * 11, vy = ux * 11;
      g.moveTo(cx + ux * r0, cy + uy * r0).lineTo(cx + ux * r1, cy + uy * r1).stroke({ width: 6, color: 0xffffff, alpha: 0.85, cap: 'round' });
      g.poly([tip[0], tip[1], cx + ux * r1 + vx, cy + uy * r1 + vy, cx + ux * r1 - vx, cy + uy * r1 - vy]).fill({ color: TEAM_COL[p.team] }).stroke({ width: 3, color: 0xffffff });
    });
    for (const i of this.locals) {
      const sp = this.players[i], p = s.players[i];
      if (!sp?.visible) continue;
      const top = sp.y - px(dims(p.form)[1]) - 26 - Math.abs(Math.sin(s.tick / 12)) * 6;
      g.poly([sp.x - 11, top - 14, sp.x + 11, top - 14, sp.x, top]).fill({ color: TEAM_COL[p.team] }).stroke({ width: 3, color: 0xffffff });
    }

    // at the beetle, tell this screen's players that holding Down boards it (or tugs an enemy rider off)
    let tip: { act: 'ride' | 'tug'; team: number } | null = null;
    for (const i of this.locals) { const a = beetleAction(s, w, s.players[i], 100 * FP); if (a) { tip = { act: a, team: s.players[i].team }; break; } }
    this.beetleTip.visible = !!tip;
    if (tip) {
      const bx = px(bt.x), by = 1040 - 128 - Math.abs(Math.sin(s.tick / 10)) * 6;
      const text = tip.act === 'ride' ? 'Hold down to ride' : 'Hold down to pull off';
      if (this.beetleTip.text !== text) this.beetleTip.text = text;
      this.beetleTip.style.fill = TEAM_COL[tip.team];
      this.beetleTip.position.set(bx, by - 18);
      g.poly([bx - 12, by - 12, bx + 12, by - 12, bx, by + 2]).fill({ color: TEAM_COL[tip.team] }).stroke({ width: 3, color: 0xffffff });
    }

    // name tags: drawn over the darkness so a couch crowd can always find themselves
    s.players.forEach((p, i) => {
      const name = this.labels[i];
      let tag = this.tags[i];
      if (!name) { if (tag) tag.visible = false; return; }
      if (!tag) {
        tag = new Text({ text: '', style: { fontFamily: 'Fredoka, Trebuchet MS, sans-serif', fontWeight: '700', fontSize: 26, fill: TEAM_COL[p.team], stroke: { color: 0x02060c, width: 6, join: 'round' } } });
        tag.anchor.set(0.5, 1); this.tagLayer.addChild(tag); this.tags[i] = tag;
      }
      if (tag.text !== name) tag.text = name;
      const sp = this.players[i];
      tag.visible = !!sp?.visible;
      if (tag.visible) tag.position.set(sp.x, sp.y - px(dims(p.form)[1]) - 22);
    });

    // bolts & loose seeds (pooled)
    this.pool(this.bolts, s.bolts.length, (i) => this.spr(`fx.flare_bolt_${TEAM[s.bolts[i].team]}`));
    s.bolts.forEach((b, i) => { const sp = this.bolts[i]; this.setTex(sp, `fx.flare_bolt_${TEAM[b.team]}`); sp.anchor.set(0.8, 0.5); sp.position.set(px(b.x), px(b.y)); sp.rotation = Math.atan2(b.vy, b.vx); });
    this.pool(this.loose, s.loose.length, () => this.spr('world.glowseed', 1.2));
    s.loose.forEach((sd, i) => { const sp = this.loose[i]; sp.anchor.set(0.5, 1); sp.position.set(px(sd.x), px(sd.y)); });

    // fx
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.life--; f.s.alpha = Math.min(1, f.life / (f.max * 0.6)); f.s.y += f.vy; f.s.scale.set(f.s.scale.x + f.grow);
      if (f.life <= 0) { f.s.destroy(); this.fx.splice(i, 1); }
    }

    // darkness
    const d = this.dark; d.clear();
    const edge = Math.min(1, Math.abs(ph - 0.5) * 30, Math.abs(ph - 1) * 30, ph * 30);
    const a = (dark ? 0.42 : 0) * (dark ? Math.min(1, edge) : 1);
    if (a > 0) d.rect(0, 0, 1920, 1080).fill({ color: 0x02060c, alpha: a });

    // debug: hitboxes
    const dg = this.debugG; dg.clear();
    if (this.debug) {
      for (const p of s.players) {
        if (!p.alive) continue;
        const [hw, h] = dims(p.form);
        dg.rect(px(p.x - hw), px(p.y - h), px(hw * 2), px(h)).stroke({ width: 2, color: TEAM_COL[p.team] });
        if (p.form === 'lance' && p.strike > 0) { const [lx, ly, lw, lh] = lanceBoxOf(w, p.form, p.x, p.y, p.aimX, p.aimY); dg.rect(px(lx - lw), px(ly - lh), px(lw * 2), px(lh)).stroke({ width: 2, color: 0xff3355 }); }
      }
      for (let c = 0; c <= 48; c++) dg.moveTo(c * 40, 0).lineTo(c * 40, 1080).stroke({ width: 1, color: 0xffffff, alpha: 0.06 });
      void TILE;
    }
    this.app.render();
  }

  private pool(arr: Sprite[], n: number, make: (i: number) => Sprite) {
    while (arr.length < n) { const s = make(arr.length); this.dynamic.addChild(s); arr.push(s); }
    arr.forEach((s, i) => { s.visible = i < n; });
  }

  private pose(p: Player, s: State): string {
    const team = TEAM[p.team];
    const moving = p.onGround && p.vx !== 0;
    const step = (s.tick >> 3) & 1;
    switch (p.form) {
      case 'matriarch': {
        const pose = p.dive > 0 ? 'dive' : p.shield > 60 ? 'hurt' : (!p.onGround && (p.vy < 0 || step)) ? 'flap' : 'idle';
        return `characters.${team}.matriarch_${pose}`;
      }
      case 'gossamer': return `characters.${team}.gossamer_${p.carrying ? 'carry' : 'run'}`;
      case 'lance': return `characters.${team}.ember_lance${p.swift ? '_swift' : ''}_${p.strike > 0 ? 'strike' : !p.onGround ? 'fly' : 'idle'}`;
      case 'flare': return `characters.${team}.ember_flare${p.swift ? '_swift' : ''}_${p.recharge > this.world.tun.fRecharge - 10 ? 'shoot' : !p.onGround ? 'fly' : 'idle'}`;
      default: return `characters.${team}.glimmer_${p.carrying ? 'carry' : p.riding ? 'idle' : !p.onGround ? 'jump' : moving && step ? 'run' : 'idle'}`;
    }
  }
}
