// The page tools/render.ts opens in headless Chromium: the game's own renderer (src/client/render.ts)
// drawing a recorded match at a tick. Bundled with esbuild; never part of the game build.
import { Renderer, type Asset } from '../src/client/render';
import { parseLog, Replayer } from '../src/net/replay';
import { hashState } from '../src/sim/sim';

/**
 * ticks played through the renderer before a frame, so effects in flight (sparks, shake, trails) are on
 * screen
 */
const WARM_UP_TICKS = 90;
/** a later frame this close is reached by stepping; anything further (or earlier) seeks */
const STEP_AHEAD_LIMIT = 600;

const renderer = new Renderer();
let replayer: Replayer | null = null;

export interface DrawnFrame {
  tick: number;
  hash: string;
}

const api = {
  async init(): Promise<void> {
    const response = await fetch('/manifest.json');
    const manifest: { assets: Asset[] } = await response.json();
    const host = document.getElementById('stageHost');
    if (!host) {
      throw new Error('the render page has no #stageHost');
    }
    await renderer.init(host, manifest.assets, '/', () => {});
  },

  /** Load a match log; returns its last tick. */
  load(text: string): number {
    replayer = new Replayer(parseLog(text));
    renderer.setup(replayer.w, replayer.s);
    return replayer.log.lastTick;
  },

  /**
   * Draw `tick` as `slot`'s team sees it (-1: everything); returns the tick and state hash actually drawn.
   */
  async frame(tick: number, slot: number): Promise<DrawnFrame> {
    if (!replayer) {
      throw new Error('no log loaded');
    }
    const current = replayer.s.tick;
    if (tick < current || tick > current + STEP_AHEAD_LIMIT) {
      replayer.seek(Math.max(0, tick - WARM_UP_TICKS));
      renderer.setup(replayer.w, replayer.s);
    }
    while (replayer.s.tick < tick && replayer.s.winner < 0) {
      renderer.capture(replayer.s);
      renderer.events(replayer.stepOnce(), replayer.s);
    }
    const team = slot >= 0 ? replayer.s.players[slot].team : -1;
    renderer.draw(replayer.s, 1, team);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return { tick: replayer.s.tick, hash: hashState(replayer.s) };
  },
};

export type RenderApi = typeof api;
declare global {
  interface Window {
    __render: RenderApi;
  }
}
window.__render = api;
