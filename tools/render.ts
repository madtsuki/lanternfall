// Headless rendering (AGENTS.md §5): the game's real renderer in headless Chromium (Playwright), so a frame
// is what players see on the playfield. tools/render-page.ts is bundled with esbuild and served with assets/
// from a local port (sirv); the page replays the log to the tick and draws it, and its state hash must equal
// Node's for that tick. The HUD strip above the playfield is DOM in src/client/main.ts and is not in these
// frames.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import sirv from 'sirv';
// @ts-expect-error plain JS helper
import { buildDefines } from './build-info.mjs';
import { parseLog, Replayer } from '../src/net/replay';
import { hashState } from '../src/sim/sim';
import type { Viewer } from './session';

const ROOT = path.join(import.meta.dirname, '..');
const PAGE_HTML =
  '<!doctype html><meta charset="utf-8"><title>render</title>' +
  '<body style="margin:0;background:#000;overflow:hidden">' +
  '<div id="stageHost" style="width:1920px;height:1080px"></div><script src="/page.js"></script>';

/** Bundle a file, or a snippet of TypeScript, for the browser (the same esbuild the relay build uses). */
export async function bundle(entry: { file: string } | { code: string }): Promise<string> {
  const input =
    'file' in entry
      ? { entryPoints: [entry.file] }
      : { stdin: { contents: entry.code, resolveDir: ROOT, loader: 'ts' as const } };
  const result = await build({
    ...input,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    define: buildDefines(),
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

/** Headless Chromium, or an error that says how to install it. */
export async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new Error(`could not start headless Chromium (run \`npx playwright install chromium\`): ${reason}`);
  }
}

/** Serve the render page, its bundle, and assets/ at the root, on a free local port. */
async function serve(pageScript: string): Promise<http.Server> {
  const assets = sirv(path.join(ROOT, 'assets'), { dev: true });
  const server = http.createServer((request, response) => {
    const url = (request.url ?? '/').split('?')[0];
    if (url === '/') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE_HTML);
    } else if (url === '/page.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(pageScript);
    } else {
      assets(request, response, () => {
        response.writeHead(404).end();
      });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

export interface Frame {
  tick: number;
  hash: string;
  png: Buffer;
}

export class PageRenderer {
  private loadedText = '';
  private nodeReplay: Replayer | null = null;

  private constructor(
    private browser: Browser,
    private server: http.Server,
    private page: Page,
  ) {}

  static async open(): Promise<PageRenderer> {
    const pageScript = await bundle({ file: path.join(ROOT, 'tools', 'render-page.ts') });
    const server = await serve(pageScript);
    let browser: Browser | null = null;
    try {
      browser = await launch();
      const page = await browser.newPage({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
      });
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const { port } = server.address() as AddressInfo;
      await page.goto(`http://127.0.0.1:${port}/`);
      try {
        await page.evaluate(() => window.__render.init());
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`renderer failed to start: ${[reason, ...pageErrors].join(' | ')}`);
      }
      return new PageRenderer(browser, server, page);
    } catch (error) {
      await browser?.close();
      server.close();
      throw error;
    }
  }

  /** The playfield at `tick` of the log `text`, as `viewer` sees it. */
  async frame(text: string, tick: number, viewer: Viewer = 'god'): Promise<Frame> {
    if (text !== this.loadedText) {
      await this.page.evaluate((logText) => window.__render.load(logText), text);
      this.loadedText = text;
      this.nodeReplay = new Replayer(parseLog(text));
    }
    const nodeReplay = this.nodeReplay;
    if (!nodeReplay) {
      throw new Error('no log loaded');
    }
    const slot = viewer === 'god' ? -1 : viewer;
    const drawn = await this.page.evaluate(
      ([frameTick, frameSlot]) => window.__render.frame(frameTick, frameSlot),
      [tick, slot] as const,
    );
    nodeReplay.seek(tick);
    const expectedHash = hashState(nodeReplay.s);
    if (drawn.hash !== expectedHash || drawn.tick !== nodeReplay.s.tick) {
      throw new Error(
        `the browser's replay differs from Node's at tick ${drawn.tick}: ${drawn.hash} vs ${expectedHash}`,
      );
    }
    const png = await this.page.locator('#stage').screenshot({ type: 'png' });
    return { tick: drawn.tick, hash: drawn.hash, png };
  }

  async close(): Promise<void> {
    await this.browser.close();
    this.server.close();
  }
}

export interface RenderOptions {
  from: number;
  to?: number;
  /** ticks between frames: 60 for PNGs, 2 (30 fps) for a video, unless given */
  every?: number;
  /** frame.png or clip.mp4 */
  out: string;
  as?: Viewer;
}

export interface RenderResult {
  files: string[];
  frames: { tick: number; hash: string }[];
}

/** Pipe PNG frames into ffmpeg (the video encoder; it must be on PATH) to make an .mp4. */
function startVideo(out: string, framesPerSecond: number) {
  const ffmpeg = spawn(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(framesPerSecond),
      '-c:v',
      'png',
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      out,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const finished = new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', (error) => reject(new Error(`ffmpeg: ${error.message}`)));
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });
  return {
    async write(png: Buffer): Promise<void> {
      if (!ffmpeg.stdin.write(png)) {
        await once(ffmpeg.stdin, 'drain');
      }
    },
    async finish(): Promise<void> {
      ffmpeg.stdin.end();
      await finished;
    },
  };
}

/**
 * Render ticks from..to of a log. `out` ending in .mp4 makes a video; otherwise PNGs: one file when there is
 * no `to`, else <out>-<tick>.png every `every` ticks.
 */
export async function renderLog(text: string, options: RenderOptions): Promise<RenderResult> {
  const lastTick = parseLog(text).lastTick;
  const from = Math.max(0, Math.min(options.from, lastTick));
  const to = Math.max(from, Math.min(options.to ?? from, lastTick));
  const asVideo = options.out.endsWith('.mp4');
  const every = Math.max(1, options.every ?? (asVideo ? 2 : 60));
  const stem = options.out.replace(/\.png$/, '');
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });

  const result: RenderResult = { files: [], frames: [] };
  const renderer = await PageRenderer.open();
  try {
    const video = asVideo ? startVideo(options.out, 60 / every) : null;
    for (let tick = from; tick <= to; tick += every) {
      const frame = await renderer.frame(text, tick, options.as);
      result.frames.push({ tick: frame.tick, hash: frame.hash });
      if (video) {
        await video.write(frame.png);
        continue;
      }
      const file = to === from ? `${stem}.png` : `${stem}-${String(tick).padStart(6, '0')}.png`;
      fs.writeFileSync(file, frame.png);
      result.files.push(file);
    }
    if (video) {
      await video.finish();
      result.files.push(options.out);
    }
  } finally {
    await renderer.close();
  }
  return result;
}
