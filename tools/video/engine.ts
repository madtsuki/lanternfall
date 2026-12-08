// Films a Lanternfall video frame by frame.
//
// The sim is deterministic, so each shot is planned in Node first (same Match, same bots, same seed: we know every
// position and event before rendering). Then headless Chrome runs the real client under vite dev; the dev-only
// window.__film hook steps it exactly N ticks per video frame and draws with our camera, and we screenshot each frame
// straight into ffmpeg. Sound is mixed afterwards from the game's own SFX at the frames their events happened.
import { spawn, ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Match, lineup } from '../../src/net/match';
import type { Ev } from '../../src/sim/sim';
import type { Tier } from '../../src/ai/bot';

export const FPS = 30;
export const W = 1920,
  H = 1080;

// ------------------------------------------------------------------ planning (Node, same sim as the browser)
export interface MatchKey {
  map: string;
  seed: number;
  size: number;
  tier: Tier;
}
export interface Track {
  key: MatchKey;
  endTick: number;
  winner: number;
  winBy: string;
  /** per tick: x, y for each player (world px), then beetle x */
  pos: Int16Array[];
  alive: Uint8Array[];
  riding: Uint8Array[];
  ev: Ev[];
  slots: { team: number; role: string }[];
  /** fixed things on the map, world px */
  stones: { x: number; y: number }[];
  kilns: { x: number; y: number; type: string }[];
  hearths: { x: number; y: number; team: string }[];
}
const tracks = new Map<string, Track>();
const keyOf = (k: MatchKey) => `${k.map}/${k.seed}/${k.size}/${k.tier}`;

export function plan(k: MatchKey): Track {
  const id = keyOf(k);
  if (tracks.has(id)) return tracks.get(id)!;
  const m = Match.create(k.seed, lineup(k.seed, k.size, [], [k.tier, k.tier]), 'node', k.map);
  const pos: Int16Array[] = [],
    alive: Uint8Array[] = [],
    riding: Uint8Array[] = [],
    ev: Ev[] = [];
  const snap = () => {
    const n = m.s.players.length,
      p = new Int16Array(n * 2 + 1),
      a = new Uint8Array(n),
      r = new Uint8Array(n);
    m.s.players.forEach((q, i) => {
      p[i * 2] = Math.round(q.x / 256);
      p[i * 2 + 1] = Math.round(q.y / 256);
      a[i] = q.alive ? 1 : 0;
      r[i] = q.riding ? 1 : 0;
    });
    p[n * 2] = Math.round(m.s.beetle.x / 256);
    pos.push(p);
    alive.push(a);
    riding.push(r);
  };
  snap();
  while (m.s.winner < 0 && m.s.tick < 60 * 60 * 8) {
    ev.push(...m.tick());
    snap();
  }
  const t: Track = {
    key: k,
    endTick: m.s.tick,
    winner: m.s.winner,
    winBy: m.s.winBy,
    pos,
    alive,
    riding,
    ev,
    slots: m.s.players.map((p) => ({ team: p.team, role: p.role })),
    stones: m.s.stones.map((x) => ({ x: x.x / 256, y: x.y / 256 })),
    kilns: m.s.kilns.map((x) => ({ x: x.x / 256, y: x.y / 256, type: x.type })),
    hearths: m.w.map.objects
      .filter((o) => o.type === 'hearth')
      .map((o) => ({ x: o.x, y: o.y, team: String(o.team) })),
  };
  tracks.set(id, t);
  return t;
}
export const evs = (t: Track, e: string, f: (x: Ev) => boolean = () => true) =>
  t.ev.filter((x) => x.e === e && f(x));
export const at = (t: Track, tick: number, slot: number) => {
  const p = t.pos[Math.max(0, Math.min(t.pos.length - 1, tick))];
  return { x: p[slot * 2], y: p[slot * 2 + 1] };
};
export const beetleAt = (t: Track, tick: number) => ({
  x: t.pos[Math.min(t.pos.length - 1, tick)][t.slots.length * 2],
  y: 1010,
});

// ------------------------------------------------------------------ shots
export interface Cam {
  x: number;
  y: number;
  zoom: number;
}
/** where the camera looks at a tick: a fixed point, the whole map, or a player / the beetle (smoothed later) */
export type Aim =
  | { kind: 'wide' }
  | { kind: 'point'; x: number; y: number }
  | { kind: 'slot'; slot: number }
  | { kind: 'beetle' }
  | { kind: 'fn'; at: (tick: number) => { x: number; y: number } };
export interface FrameCtx {
  /** frame within the shot, frames in the shot, seconds into the shot, seconds left */
  f: number;
  n: number;
  sec: number;
  left: number;
  tick: number;
  ev: Ev[];
  cam: Cam;
  track?: Track;
  /** world point -> screen px */
  screen: (x: number, y: number) => { x: number; y: number };
}
export interface Shot {
  /** omitted: a card with no game behind it (the previous shot's last frame stays, blurred) */
  match?: MatchKey;
  from?: number;
  /** length in seconds */
  secs: number;
  /** ticks per frame: 2 is real time at 30 fps, 1 is half speed */
  rate?: number;
  aim?: Aim;
  zoom?: number | ((p: number) => number);
  /** smoothing window for followed subjects, in ticks either side */
  smooth?: number;
  blur?: number | ((p: number) => number);
  hud?: boolean;
  overlay?: (c: FrameCtx) => string;
}

// ------------------------------------------------------------------ Chrome over CDP
class Cdp {
  private id = 0;
  private pending = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  constructor(private ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        m.error ? p.no(new Error(m.error.message)) : p.ok(m.result);
      }
      if (m.method === 'Runtime.exceptionThrown')
        console.error(
          'page error:',
          m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text,
        );
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
        console.error('page console:', m.params.args.map((a: any) => a.value ?? a.description).join(' '));
    });
  }
  send(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((ok, no) => {
      // a call that never answers would hang the recording silently: fail loudly instead
      const timer = setTimeout(() => {
        this.pending.delete(id);
        no(new Error(`CDP ${method} timed out`));
      }, 30_000);
      this.pending.set(id, {
        ok: (v) => {
          clearTimeout(timer);
          ok(v);
        },
        no: (e) => {
          clearTimeout(timer);
          no(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails)
      throw new Error(
        `page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n  in: ${expression.slice(0, 200)}`,
      );
    return r.result.value as T;
  }
}

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openPage(url: string, profile: string): Promise<{ cdp: Cdp; chrome: ChildProcess }> {
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${W},${H}`,
      '--hide-scrollbars',
      '--mute-audio',
      '--force-device-scale-factor=1',
      '--ignore-gpu-blocklist',
      '--enable-gpu-rasterization',
      '--use-angle=d3d11',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let ws = '';
  for (let i = 0; i < 100 && !ws; i++) {
    await sleep(200);
    try {
      const l = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
        type: string;
        webSocketDebuggerUrl: string;
      }[];
      ws = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl ?? '';
    } catch {
      /* not up yet */
    }
  }
  if (!ws) throw new Error('Chrome did not start');
  const sock = new WebSocket(ws, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  await new Promise((r, j) => {
    sock.once('open', r);
    sock.once('error', j);
  });
  const cdp = new Cdp(sock);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: W,
    height: H,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // Cut the page off from vite's hot reload: any file change in the repo (Tailwind scans them all) would otherwise
  // reload the page mid-film. The HMR socket opens and then hears nothing; every other socket is untouched.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
    const Real = WebSocket;
    window.WebSocket = function (url, proto) {
      if (proto !== 'vite-hmr' && !(Array.isArray(proto) && proto.includes('vite-hmr'))) return new Real(url, proto);
      const t = new EventTarget(); t.readyState = 1; t.send = () => {}; t.close = () => {};
      setTimeout(() => t.dispatchEvent(new Event('open')), 0);
      return t;
    };
    Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  })();`,
  });
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 300; i++) {
    await sleep(200);
    try {
      if (await cdp.eval<boolean>(`!!window.__film && document.querySelector('#loading')?.hidden === true`))
        break;
    } catch {
      /* navigating */
    }
  }
  await cdp.eval('document.fonts.ready.then(() => true)');
  return { cdp, chrome };
}

const FILM_CSS = readFileSync('tools/video/film.css', 'utf8');

// ------------------------------------------------------------------ the camera
function clampCam(c: Cam): Cam {
  const z = Math.max(1, c.zoom),
    hw = W / 2 / z,
    hh = H / 2 / z;
  return { zoom: z, x: Math.min(W - hw, Math.max(hw, c.x)), y: Math.min(H - hh, Math.max(hh, c.y)) };
}
function aimAt(a: Aim, t: Track | undefined, tick: number): { x: number; y: number } {
  if (a.kind === 'wide' || !t) return { x: W / 2, y: H / 2 };
  if (a.kind === 'point') return a;
  if (a.kind === 'beetle') return beetleAt(t, tick);
  if (a.kind === 'fn') return a.at(tick);
  const p = at(t, tick, a.slot);
  return { x: p.x, y: p.y - 30 };
}
/** average the subject over a window either side, unwrapping the wrap-around edge, so the camera glides */
function smoothAim(a: Aim, t: Track | undefined, tick: number, win: number) {
  const c = aimAt(a, t, tick);
  if (a.kind === 'wide' || a.kind === 'point' || win <= 0) return c;
  let sx = 0,
    sy = 0,
    n = 0;
  for (let d = -win; d <= win; d += 2) {
    const p = aimAt(a, t, tick + d);
    let dx = p.x - c.x;
    if (dx > W / 2) dx -= W;
    if (dx < -W / 2) dx += W;
    sx += c.x + dx;
    sy += p.y;
    n++;
  }
  return { x: sx / n, y: sy / n };
}

// ------------------------------------------------------------------ sound
interface Hit {
  t: number;
  id: string;
  vol: number;
  rate: number;
}
const SFX: Record<string, string> = {
  jump: 'jump',
  bounce: 'jump',
  flap: 'flap',
  seed_picked: 'seed_pickup',
  deposit: 'seed_deposit',
  transform: 'transform',
  kiln_enter: 'transform',
  strike: 'lance_strike',
  shot: 'flare_shot',
  clash: 'clash',
  block: 'clash',
  beetle_mount: 'beetle_mount',
  tug: 'beetle_tug',
  kiln_claimed: 'kiln_claim',
  stone_lit: 'moonstone_lit',
  moonset: 'moonset',
  wick_lost: 'matriarch_death',
};
/** the same choices as src/client/audio.ts for a spectator: no one's jumps and flaps, everything else at 0.55 */
function sfxFor(e: Ev): { id: string; vol: number } | null {
  if (e.e === 'kill') return { id: e.form === 'matriarch' ? 'wick_snuff' : 'glimmer_death', vol: 0.8 };
  if (e.e === 'win') return { id: 'win_stinger', vol: 1 };
  if (e.noisy) return null;
  const id = SFX[e.e];
  return id ? { id, vol: 0.55 } : null;
}
const RATE = 44100;
function readWav(path: string): Float32Array {
  const b = readFileSync(path);
  let o = 12,
    sr = 22050,
    data: Buffer | null = null,
    ch = 1;
  while (o < b.length) {
    const id = b.toString('ascii', o, o + 4),
      len = b.readUInt32LE(o + 4);
    if (id === 'fmt ') {
      ch = b.readUInt16LE(o + 10);
      sr = b.readUInt32LE(o + 12);
    }
    if (id === 'data') data = b.subarray(o + 8, o + 8 + len);
    o += 8 + len + (len & 1);
  }
  const n = data!.length / 2 / ch,
    src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = data!.readInt16LE(i * 2 * ch) / 32768;
  const out = new Float32Array(Math.floor((n * RATE) / sr));
  for (let i = 0; i < out.length; i++) {
    const x = (i * sr) / RATE,
      j = Math.floor(x),
      f = x - j;
    out[i] = (src[j] ?? 0) * (1 - f) + (src[j + 1] ?? 0) * f;
  }
  return out;
}
export function writeWav(path: string, l: Float32Array, r = l) {
  const n = l.length,
    b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), 44 + i * 4);
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), 46 + i * 4);
  }
  writeFileSync(path, b);
}
function mixSfx(hits: Hit[], secs: number, gain: number): Float32Array {
  const out = new Float32Array(Math.ceil(secs * RATE) + RATE);
  const cache = new Map<string, Float32Array>(),
    last = new Map<string, number>();
  for (const h of hits.sort((a, b) => a.t - b.t)) {
    if ((last.get(h.id) ?? -1) > h.t - 0.05) continue; // as the client: one of a kind per 50 ms
    last.set(h.id, h.t);
    if (!cache.has(h.id)) cache.set(h.id, readWav(join('assets/audio/sfx', `${h.id}.wav`)));
    const s = cache.get(h.id)!,
      o = Math.round(h.t * RATE);
    for (let i = 0; i < s.length && o + i < out.length; i++) out[o + i] += s[i] * h.vol * gain;
  }
  return out;
}

// ------------------------------------------------------------------ render a film
export interface Film {
  name: string;
  shots: Shot[];
  music?: (secs: number) => [Float32Array, Float32Array];
  sfxGain?: number;
  musicGain?: number;
}

export async function record(
  film: Film,
  opts: { url: string; outDir: string; profile: string; only?: number },
) {
  mkdirSync(opts.outDir, { recursive: true });
  const { cdp, chrome } = await openPage(opts.url, opts.profile);
  await cdp.eval(`(() => {
    const st = document.createElement('style'); st.textContent = ${JSON.stringify(FILM_CSS)}; document.head.appendChild(st);
    const ov = document.createElement('div'); ov.id = 'film'; document.body.appendChild(ov);
    document.body.classList.add('filming');
    return true; })()`);
  const silent = join(opts.outDir, `${film.name}.video.mp4`);
  const ff = spawn(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(FPS),
      '-c:v',
      'mjpeg',
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(FPS),
      silent,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const done = new Promise<void>((ok, no) =>
    ff.on('close', (c) => (c === 0 ? ok() : no(new Error(`ffmpeg exited ${c}`)))),
  );

  const hits: Hit[] = [];
  let frame = 0,
    current = '',
    curTick = 0;
  const t0 = Date.now();
  const shots = opts.only !== undefined ? [film.shots[opts.only]] : film.shots;
  for (const [si, shot] of shots.entries()) {
    const n = Math.round(shot.secs * FPS),
      rate = shot.rate ?? 2;
    const track = shot.match ? plan(shot.match) : undefined;
    if (shot.match) {
      const id = keyOf(shot.match),
        from = shot.from ?? 0;
      if (id !== current || from < curTick) {
        await cdp.eval(`(window.__film.start(${JSON.stringify(shot.match)}), true)`);
        current = id;
        curTick = 0;
      }
      if (from > curTick) {
        await cdp.eval(`(window.__film.step(${from - curTick}), true)`);
        curTick = from;
      }
    }
    await cdp.eval(`document.body.classList.toggle('nohud', ${shot.hud === false}), true`);
    for (let f = 0; f < n; f++) {
      const p = n > 1 ? f / (n - 1) : 0;
      let ev: Ev[] = [];
      if (shot.match) {
        const r = await cdp.eval<{ ev: Ev[]; tick: number }>(
          `(() => { const r = window.__film.step(${rate}); return { ev: r.ev, tick: r.tick }; })()`,
        );
        ev = r.ev;
        curTick = r.tick;
        for (const e of ev) {
          const s = sfxFor(e);
          if (s)
            hits.push({
              t: (frame + (e.tick - (curTick - rate)) / rate) / FPS,
              id: s.id,
              vol: s.vol,
              rate: 1,
            });
        }
      }
      const zoom = typeof shot.zoom === 'function' ? shot.zoom(p) : (shot.zoom ?? 1);
      const aim = smoothAim(shot.aim ?? { kind: 'wide' }, track, curTick, shot.smooth ?? 24);
      const cam = clampCam({ ...aim, zoom });
      const screen = (x: number, y: number) => ({
        x: (x - cam.x) * cam.zoom + W / 2,
        y: (y - cam.y) * cam.zoom + H / 2,
      });
      const ctx: FrameCtx = {
        f,
        n,
        sec: f / FPS,
        left: (n - f) / FPS,
        tick: curTick,
        ev,
        cam,
        track,
        screen,
      };
      const html = shot.overlay ? shot.overlay(ctx) : '';
      const blur = typeof shot.blur === 'function' ? shot.blur(p) : (shot.blur ?? 0);
      await cdp.eval(`(() => {
        ${shot.match ? `window.__film.draw(${JSON.stringify(cam)});` : ''}
        document.getElementById('stageHost').style.filter = ${JSON.stringify(blur ? `blur(${blur}px) brightness(${1 - Math.min(blur, 12) / 30})` : '')};
        document.getElementById('film').innerHTML = ${JSON.stringify(html)};
        return new Promise((r) => { requestAnimationFrame(() => r(true)); setTimeout(() => r(true), 100); });
      })()`);
      const shotImg = await cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 93,
        optimizeForSpeed: true,
      });
      if (!ff.stdin!.write(Buffer.from(shotImg.data, 'base64')))
        await new Promise((r) => ff.stdin!.once('drain', r));
      frame++;
    }
    const el = (Date.now() - t0) / 1000;
    console.log(
      `${film.name}: shot ${si + 1}/${shots.length} done, ${frame} frames (${(frame / FPS).toFixed(1)} s of video) in ${el.toFixed(0)} s`,
    );
  }
  ff.stdin!.end();
  await done;
  chrome.kill();

  const secs = frame / FPS;
  const fx = mixSfx(hits, secs, film.sfxGain ?? 0.55);
  const [ml, mr] = film.music ? film.music(secs) : [new Float32Array(fx.length), new Float32Array(fx.length)];
  const len = Math.ceil(secs * RATE),
    L = new Float32Array(len),
    R = new Float32Array(len),
    mg = film.musicGain ?? 0.5;
  for (let i = 0; i < len; i++) {
    const fade = Math.min(1, (len - i) / (RATE * 1.5));
    L[i] = Math.tanh((fx[i] + (ml[i] ?? 0) * mg) * fade * 1.1);
    R[i] = Math.tanh((fx[i] + (mr[i] ?? 0) * mg) * fade * 1.1);
  }
  const wav = join(opts.outDir, `${film.name}.wav`);
  writeWav(wav, L, R);
  const out = join(opts.outDir, `${film.name}.mp4`);
  await new Promise<void>((ok, no) =>
    spawn(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        silent,
        '-i',
        wav,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-shortest',
        '-movflags',
        '+faststart',
        out,
      ],
      { stdio: 'inherit' },
    ).on('close', (c) => (c === 0 ? ok() : no(new Error(`mux exited ${c}`)))),
  );
  console.log(`${film.name}: wrote ${out} (${secs.toFixed(1)} s)`);
  return out;
}
