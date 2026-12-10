/// <reference types="vite/client" />
// Browser client: menus, fixed-timestep loop, local devices, HUD. The sim and bots are the same code the CLI runs.
import './style.css';
import { Renderer, Asset } from './render';
import { Input, Device, mountTouch } from './input';
import { Sfx } from './audio';
import { options, mountOptions, onOptions, setOption, mergeSaved } from './options';
import {
  lockRules,
  mountAdvanced,
  resetRules,
  savedOverrides,
  setRoomRules,
  syncAdvanced,
  tuneOverrides,
} from './advanced';
import { mountKeys } from './keys';
import { FirstNight } from './firstnight';
import { WEARABLES, SEASONAL, resolveHat, hatName, hatNote, hatGroupName } from './cosmetics';
import { t, tKey, tList, onLocale } from './i18n';
import { startLocale, setPageVars, mountLanguage } from './locale';
import { parseLog, Replayer } from '../net/replay';
import { awards } from './awards';
import { Match, lineup, SlotSpec, simBuild } from '../net/match';
import { RollbackSession } from '../net/rollback';
import { NetClient, uploadLog, RoomMsg } from '../net/online';
import type { TuneOverrides } from '../sim/world';
import { PadLink, PadInbox, p2pSupported, type Sig } from '../net/p2p';
/** a phone that has sent nothing for this long (it resends every 100 ms over its link, every 500 ms through the relay) is let go of: no stuck buttons */
const PAD_SILENT_MS = 1500;
import {
  B,
  TEAM,
  Ev,
  progress,
  hashState,
  Team,
  wicksFor,
  beetleAction,
  isDark,
  socketsFor,
  holdFor,
} from '../sim/sim';
import { observeAscii } from '../sim/observe';
import { renderSVG } from 'uqr';
import { SCREEN_GRACE_MS, type PadView } from '../net/protocol';
import { isHandheld } from './device';
import { challengeToken } from './challenge';
import type { Tier } from '../ai/bot';
import { MAPS, DEFAULT_MAP, compileTuning } from '../sim/world';
import tuningJson from '../../data/tuning.json';
import { BUILD_LABEL, GIT_COMMIT } from '../version';

const BASE = import.meta.env.BASE_URL;
for (const el of document.querySelectorAll<HTMLElement>('.build-label')) {
  el.textContent = `v${BUILD_LABEL}`;
  el.title = `commit ${GIT_COMMIT}`; // i18n-exempt: a build id for bug reports, the same in every language
}
const TOUCH = matchMedia('(pointer: coarse)').matches;
/** on-screen buttons only while a human is playing, never over menus */
const syncTouch = () => {
  $('#touch').hidden = !(
    TOUCH &&
    !attract &&
    !watchingBots() &&
    $('#menu').hidden &&
    $('#pause').hidden &&
    $('#end').hidden &&
    $('#lobby').hidden
  );
};
type Kind = 'normal' | 'first';
/** what the last match was, so Rematch repeats it */
let lastKind: Kind = 'normal';
/** a bots-only match from the Watch mode (First Night is always played, whatever the menu says) */
const watchingBots = () => settings.mode === 'watch' && lastKind === 'normal' && !isOnline();
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const TICK_MS = 1000 / 60;
const COUNTDOWN = 180;

type Mode = 'solo' | 'couch' | 'coop' | 'room' | 'watch';
/** `tier`: Dusk's bots, `tier2`: Dawn's (a handicap: give the side with the newer players stronger bots) */
interface Settings {
  mode: Mode;
  team: Team;
  role: 'glimmer' | 'matriarch';
  size: number;
  tier: Tier;
  tier2: Tier;
  map: string;
  share: boolean;
}
const MAP_IDS = Object.keys(MAPS);
/** the chosen map, or a seeded pick when the menu says Random */
const mapFor = (choice: string, seed: number) => (MAPS[choice] ? choice : MAP_IDS[seed % MAP_IDS.length]);
/** a local match and an online rollback session look the same to the client */
type Game = Match | RollbackSession;
interface Local {
  slot: number;
  devs: Device[];
}

const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem('lanternfall.' + k);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem('lanternfall.' + k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
};

/** a saved string, or '' (what localStorage holds is checked, never trusted) */
const savedStr = (k: string): string => {
  const v = store.get<unknown>(k, '');
  return typeof v === 'string' ? v : '';
};
const TIERS: Tier[] = ['bronze', 'silver', 'gold'];
const settings: Settings = (() => {
  const raw = store.get<unknown>('settings', {});
  const saved: Record<string, unknown> =
    raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
  if (saved.mode === 'online' || saved.mode === 'party') saved.mode = 'room'; // older saves
  return mergeSaved<Settings>(
    {
      mode: 'solo',
      team: 0,
      role: 'glimmer',
      size: 4,
      tier: 'silver',
      tier2: 'silver',
      map: DEFAULT_MAP,
      share: false,
    },
    saved,
    {
      mode: (v) => ['solo', 'couch', 'coop', 'room', 'watch'].includes(v),
      team: (v) => v === 0 || v === 1,
      role: (v) => v === 'glimmer' || v === 'matriarch',
      size: (v) => [2, 3, 4, 5].includes(v),
      tier: (v) => TIERS.includes(v),
      tier2: (v) => TIERS.includes(v),
      map: (v) => v === 'random' || !!MAPS[v],
    },
  );
})();
/** this device's pseudonymous player id (AGENTS.md §4, §6): random, made once, never tied to a name. It goes on the
 *  human slots of this device's matches so shared logs can be grouped per player without knowing who they are. */
const PLAYER_ID = (() => {
  let v = savedStr('pid');
  if (!/^p[0-9a-f]{16}$/.test(v)) {
    v =
      'p' +
      Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    store.set('pid', v);
  }
  return v;
})();
/** ticks -> "m:ss" */
const fmtTime = (ticks: number) =>
  `${Math.floor(ticks / 3600)}:${String(Math.floor(ticks / 60) % 60).padStart(2, '0')}`;
/** phones and tablets join rooms as controllers (pad.html) unless asked to be a screen */
const HANDHELD = isHandheld();
const input = new Input();
const sfx = new Sfx();
const ren = new Renderer();

let match: Game | null = null;
/** the room this screen is in (docs/GDD.md §12): it runs the match, for its own players and for its phones */
let net: NetClient | null = null;
let netSize = 3;
let endPending = false;
/** Rematch pressed while the relay was still closing the last match: start as soon as the room is free */
let rematchWanted = false;
/** the relay reported a desync in this match: its copy may never see the win, so a rematch may replace it while it still runs */
let desyncSeen = false;
/** this screen joined a running match and is replaying it to catch up: no sounds, toasts or tips until it has */
let catching = false;
const isOnline = () => !!net && !!match && match === net.session;
const session = () => match as RollbackSession;
/** VITE_RELAY_URL if set; under vite dev (or from a file) the relay on :8787 of the same host; otherwise this page's own origin,
 *  because a built page is served by the relay itself (npm run relay, or the Docker image) */
const DEFAULT_RELAY =
  (import.meta.env.VITE_RELAY_URL as string | undefined) ??
  (() => {
    const ws = location.protocol === 'https:' ? 'wss' : 'ws';
    return import.meta.env.DEV || !location.host
      ? `${ws}://${location.hostname || 'localhost'}:8787/ws`
      : `${ws}://${location.host}/ws`;
  })();
/** true while Host is waiting for its challenge token, so a second press does not open a second room */
let hosting = false;
const relayUrl = () => {
  const v = savedStr('relay');
  return /^wss?:\/\//.test(v) ? v : DEFAULT_RELAY;
};
/** the relay's HTTP address (log uploads), from its WebSocket one: wss://host/ws -> https://host */
function httpBase(): string {
  const url = new URL(relayUrl());
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = url.pathname.replace(/\/ws\/?$/, '');
  return url.toString().replace(/\/$/, '');
}
let locals: Local[] = [];
/** slots on this screen played from phones: their buttons arrive through the relay */
let phoneSlots = new Set<number>();
const padHeld = new Map<number, number>(),
  padTap = new Map<number, number>();
const padSent = new Map<number, string>(),
  padBuzz = new Map<number, number>();
/** slot -> a tip or personal message waiting to go to that slot's phone with its next feedback */
const padNote = new Map<number, string>();
/** slot -> tick until which its phone shows 'Matriarch busy' after a ping she couldn't answer */
const padBusy = new Map<number, number>();
/** direct WebRTC links from phones attached to this screen, by the phone's relay id (src/net/p2p.ts); the relay is the fallback */
const padLinks = new Map<number, PadLink>();
let padInbox = new PadInbox();
const slotOfPid = (pid: number) =>
  net?.room?.slots.findIndex((sl) => sl.pid === pid && sl.display === net!.room!.me.display) ?? -1;
const padHeard = new Map<number, number>(); // slot -> when its phone last sent anything
function closePadLinks() {
  for (const l of padLinks.values()) l.close();
  padLinks.clear();
  padInbox = new PadInbox();
  padHeard.clear();
}
/** a phone's buttons, from the relay or its link: keep the newest, and OR in taps between ticks */
function padIn(slot: number, b: number, n?: number) {
  padHeard.set(slot, performance.now()); // a repeat still says the phone is there
  if (!padInbox.accept(net?.room?.slots[slot]?.pid, n)) return;
  padHeld.set(slot, b);
  padTap.set(slot, (padTap.get(slot) ?? 0) | b);
}
/** the room's socket dropped: the screen is trying to get back in (what it was in, and its own players' seats) */
let rejoin: { code: string; seats: { slot: number; name: string }[]; tries: number; since: number } | null =
  null;
let rejoinTimer = 0;
/** the match on screen was rejoined after a dropped connection (not joined late for the first time) */
let rejoined = false;
/** how long a screen keeps trying to get back into its room: as long as the relay keeps its seat */
const REJOIN_MS = SCREEN_GRACE_MS;
/** this screen's secret for the room it is in: rejoining with it resumes its seat (its players' and its phones' slots) */
let screenKey = '';
const newScreenKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
let endTimer = 0;
/** one crash marker per match is enough */
let crashMarked = false;
let attract = true;
let paused = false;
let countdown = 0;
let speed = 1;
let acc = 0,
  last = performance.now();
let endShown = false;
let viewerTeam = -1;
let audioReady = false;
let sfxIds: string[] = [];
/** dev only: tools/video drives the match one frame at a time (window.__film), so the wall clock and its timers stay out of it */
let filming = false;
/** First Night, the guided first match (src/client/firstnight.ts), while it runs */
let guide: FirstNight | null = null;
let filmEv: Ev[] = [];

// ------------------------------------------------------------------ boot
async function boot() {
  const manifest = (await (await fetch(BASE + 'manifest.json')).json()) as { assets: Asset[] };
  sfxIds = manifest.assets.filter((a) => a.kind === 'wav').map((a) => a.id.replace('audio.sfx.', ''));
  await ren.init($('#stageHost'), manifest.assets, BASE, (f) => {
    $('#loadBar').style.width = `${Math.round(f * 100)}%`;
  });
  await startLocale();
  $('#loading').hidden = true;
  bindMenu();
  onLocale(redrawText);
  startAttract();
  showMenu();
  if (new URLSearchParams(location.search).get('room')) openLobby(); // invite link
  if (TOUCH) mountTouch($('#touch'), input);
  requestAnimationFrame(frame);
}

// any touch, click or key wakes a context the browser left suspended (made outside a gesture, or interrupted on iOS)
for (const t of ['pointerdown', 'keydown'] as const)
  addEventListener(
    t,
    () => {
      if (audioReady) sfx.resume();
    },
    { capture: true, passive: true },
  );
/** Copy to the clipboard. The platform API first; on an http origin (the LAN address a couch game is served from)
 *  navigator.clipboard does not exist, and the selection-based copy is the only thing that does (clipboard
 *  libraries wrap the same call). */
async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* blocked: try the old way */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    ta.remove();
  }
  if (!ok) throw new Error('copy blocked');
}
/** every match starts from the same flags, whoever starts it (menu, room, film) */
function resetMatchFlags() {
  attract = false;
  endShown = false;
  paused = false;
  speed = 1;
}
/** out of the room for good: its socket, its phones' links and everything remembered about its phones */
/** the code of the room this screen last offered its saved rules to: a host does it once per room */
let rulesOfferedTo = '';

/** A rule changed in the Advanced form: in a room, it becomes the room's (the relay ignores it mid-match). */
function sendRoomRules(overrides: TuneOverrides) {
  if (net?.room) net.tune(overrides);
}

/** The room's rules, as the relay just sent them, into the Advanced form and the room view. */
function syncRoomRules(client: NetClient, room: RoomMsg) {
  const roomRules = room.tune ?? {};
  const mine = savedOverrides();
  // a new room starts on the shipped rules: its host brings the rules saved on this device
  if (room.host && rulesOfferedTo !== room.code) {
    rulesOfferedTo = room.code;
    if (Object.keys(roomRules).length === 0 && Object.keys(mine).length > 0) client.tune(mine);
  }
  setRoomRules(roomRules);
  lockRules(room.playing);
  const changed = Object.keys(roomRules).length;
  $('#roomRules').textContent = changed > 0 ? t('room.rules', { count: changed }) : '';
}

function leaveRoom() {
  clearTimeout(rejoinTimer);
  rejoin = null;
  net?.close();
  net = null;
  setRoomRules(null);
  lockRules(false);
  rulesOfferedTo = '';
  closePadLinks();
  phoneSlots = new Set();
  for (const m of [padHeld, padTap, padSent, padBuzz, padNote, padBusy]) m.clear();
}

function ensureAudio() {
  if (audioReady) {
    sfx.resume();
    return;
  }
  audioReady = true;
  void sfx.init(BASE, sfxIds).then(() => {
    if (!endShown) sfx.music?.start();
  });
}

// ------------------------------------------------------------------ menus
function bindMenu() {
  document.querySelectorAll<HTMLElement>('.seg[data-k]').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || b.disabled) return;
      const v = b.dataset.v!;
      (settings as unknown as Record<string, unknown>)[k] = k === 'size' || k === 'team' ? Number(v) : v;
      store.set('settings', settings);
      syncMenu();
    });
  });
  // the map picker: step through the maps (the preview follows), or Random
  document.querySelectorAll<HTMLButtonElement>('[data-mapstep]').forEach((b) =>
    b.addEventListener('click', () => {
      const cur = MAPS[settings.map] ? settings.map : (match?.header.map ?? MAP_IDS[0]);
      settings.map =
        MAP_IDS[(MAP_IDS.indexOf(cur) + Number(b.dataset.mapstep) + MAP_IDS.length) % MAP_IDS.length];
      store.set('settings', settings);
      previewMap(settings.map);
      syncMenu();
    }),
  );
  $('#mapRandom').addEventListener('click', () => {
    settings.map = MAPS[settings.map] ? 'random' : (match?.header.map ?? MAP_IDS[0]);
    store.set('settings', settings);
    syncMenu();
  });
  $('#play').addEventListener('click', play);
  const share = $<HTMLInputElement>('#share');
  share.checked = settings.share;
  share.addEventListener('change', () => {
    settings.share = share.checked;
    store.set('settings', settings);
  });
  bindLobby();
  // the name rooms show over your firefly: editable from the main menu as well as the room's join form, one stored value
  const menuName = $<HTMLInputElement>('#menuName'),
    roomName = $<HTMLInputElement>('#netName');
  menuName.value = savedStr('name');
  menuName.addEventListener('input', () => {
    const was = savedStr('name'),
      v = menuName.value.trim().slice(0, 16);
    store.set('name', v);
    roomName.value = v;
    if (seatName === was) seatName = v; // already in a room: the next slot you take goes by the new name
  });
  roomName.addEventListener('input', () => {
    menuName.value = roomName.value;
  });
  document
    .querySelectorAll<HTMLButtonElement>('[data-act]')
    .forEach((b) => b.addEventListener('click', () => act(b.dataset.act!, b)));
  mountOptions($('#optionsForm'));
  mountLanguage($('#optionsForm'));
  mountKeys($('#keysForm'));
  mountAdvanced($('#advancedForm'), sendRoomRules);
  onOptions((current) => {
    ren.debug = current.debug;
    $('#debug').hidden = !current.debug;
  });
  $('#wardrobe').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-hat]');
    if (!b) return;
    setOption('hat', b.dataset.hat!);
    renderWardrobe();
    $<HTMLElement>(`[data-hat="${options.hat}"]`).focus();
    if (match) ren.cosmetics = hats(match.header.slots.length);
    net?.hat(resolveHat(options.hat)); // a room's other screens show it too
  });
  // menu clicks: a soft tick forward, a lower one back
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b || b.disabled || !audioReady) return;
    sfx.ui(
      ['menu', 'lobbyBack', 'optionsClose', 'reportCancel', 'resume'].includes(b.dataset.act ?? '')
        ? 'ui_back'
        : 'ui_select',
    );
  });
  input.onKey = (code) => {
    if (code === 'Escape' && rp) {
      stopReplay();
      return;
    }
    if (code === 'Escape' && !$('#report').hidden) {
      closeReport();
      return;
    }
    // Advanced opens over Options, so it closes first
    if (code === 'Escape' && !$('#advanced').hidden) {
      act('close:advanced');
      return;
    }
    if (code === 'Escape' && !$('#options').hidden) {
      act('optionsClose');
      return;
    }
    for (const id of ['rules', 'wardrobeDlg'])
      if (code === 'Escape' && !$('#' + id).hidden) {
        act(`close:${id}`);
        return;
      }
    if (code === 'Escape' && !$('#lobby').hidden && isOnline() && !session().ended) {
      act('resumeMatch');
      return;
    }
    if (code === 'Escape' && match && !attract) {
      if (endShown) return;
      paused ? act('resume') : pause();
    }
    if (code === 'F1') {
      setOption('debug', !options.debug);
      syncAdvanced();
    }
    if (code === 'F8' && match && !attract) openReport();
    if (watchingBots() && !attract && ['Digit1', 'Digit2', 'Digit3'].includes(code)) {
      speed = [1, 2, 4][Number(code.slice(5)) - 1];
      toast(t('toast.speed', { speed }));
    }
    if (
      (code === 'Enter' || code === 'Space') &&
      !$('#menu').hidden &&
      document.activeElement === document.body
    )
      play();
  };
  input.onPadLost = (k) => {
    if (!match || attract || endShown || !locals.some((l) => l.devs.includes(`pad${k}` as Device))) return;
    toast(t('toast.padLost', { n: k + 1 }));
    if (!isOnline() && !paused) pause(); // an online match can't wait; its player stands still until the gamepad is back
  };
  // long press on the playfield (touch): report a problem (AGENTS.md §6). The on-screen buttons sit outside the
  // frame. Timed by hand because the platform's long-press event (contextmenu) never fires for touch on iOS.
  {
    const f = $('#frame');
    let t = 0,
      x = 0,
      y = 0;
    const stop = () => clearTimeout(t);
    f.addEventListener('pointerdown', (e) => {
      stop();
      if (e.pointerType !== 'touch' || !match || attract || !$('#menu').hidden) return;
      x = e.clientX;
      y = e.clientY;
      t = window.setTimeout(openReport, 900);
    });
    f.addEventListener('pointermove', (e) => {
      if (Math.hypot(e.clientX - x, e.clientY - y) > 12) stop();
    });
    for (const n of ['pointerup', 'pointercancel', 'pointerleave'] as const) f.addEventListener(n, stop);
    f.addEventListener('contextmenu', (e) => {
      if (match && !attract) e.preventDefault();
    });
  }
  bindDialogs();
  syncMenu();
}

/**
 * Show or hide one of the page's overlays. The full-screen ones are native modal <dialog>s, so the platform traps
 * focus in the topmost one, makes everything behind it inert and gives focus back when it closes. `hidden` is kept
 * in step, so the rest of the client (and tools driving the page) can still ask whether an overlay is showing.
 */
function setOverlay(selector: string, open: boolean) {
  const overlay = $(selector);
  overlay.hidden = !open;
  if (!(overlay instanceof HTMLDialogElement)) return;
  if (open && !overlay.open) overlay.showModal();
  if (!open && overlay.open) overlay.close();
}

/** Esc is the client's to handle (it resumes, cancels a report, or does nothing on the end screen): a dialog
 *  never closes itself, and one the browser closed anyway is put back. */
function bindDialogs() {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog.overlay')) {
    dialog.addEventListener('cancel', (event) => event.preventDefault());
    dialog.addEventListener('close', () => {
      if (!dialog.hidden) dialog.showModal();
    });
  }
}

function play() {
  ensureAudio();
  settings.mode === 'room' ? openLobby() : startMatch();
}

function syncMenu() {
  document.querySelectorAll<HTMLElement>('.seg[data-k]').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg
      .querySelectorAll('button')
      .forEach((b) => b.setAttribute('aria-pressed', String(String(settings[k]) === b.dataset.v)));
  });
  const watch = settings.mode === 'watch';
  // every row stays in place in every mode (no layout shift); rows a mode doesn't use are disabled, not hidden
  const off: Record<string, boolean> = {
    team: watch || settings.mode === 'room', // a room picks slots in its lobby
    role: watch || settings.mode === 'room',
    size: settings.mode === 'room',
    tier: settings.mode === 'room', // room bots are always silver
    tier2: settings.mode === 'room',
  };
  for (const k of Object.keys(off)) {
    const seg = $(`.seg[data-k=${k}]`);
    seg.querySelectorAll('button').forEach((b) => {
      b.disabled = off[k];
    });
    seg.previousElementSibling?.classList.toggle('opacity-45', off[k]);
  }
  // the map: rooms pick theirs in the lobby; Random shows whichever map the preview happens to be on
  const room = settings.mode === 'room',
    random = !MAPS[settings.map];
  document.querySelectorAll<HTMLButtonElement>('[data-mapstep], #mapRandom').forEach((b) => {
    b.disabled = room;
  });
  $('#mapRandom').setAttribute('aria-pressed', String(random));
  const shown = random ? (match?.header.map ?? MAP_IDS[0]) : settings.map;
  $('#mapTitle').textContent = mapTitle(room, random, shown);
  $('#mapBlurb').textContent = mapBlurb(room, random, shown);
  $('#play').textContent = t(PLAY_LABEL[settings.mode]);
  onlineUi(room);
}
/** a map's name in the player's language (`map.<id>.name` in data/strings), else the name its file gives */
const mapName = (id: string) => tKey(`map.${id}.name`, undefined, MAPS[id]?.name ?? id);
/** the heading over the map picker */
function mapTitle(room: boolean, random: boolean, shown: string): string {
  if (room) return t('menu.map.room');
  if (random) return t('menu.map.randomTitle');
  return mapName(shown);
}
/** one line on what makes each map itself, under its name in the menu */
function mapBlurb(room: boolean, random: boolean, shown: string): string {
  if (room) return '';
  if (random) return t('menu.map.randomBlurb', { map: mapName(shown) });
  return tKey(`map.${shown}.blurb`, undefined, '');
}
/** what the big button says in each mode */
const PLAY_LABEL = {
  solo: 'play.default',
  couch: 'play.couch',
  coop: 'play.coop',
  room: 'play.room',
  watch: 'play.watch',
} as const satisfies Record<Mode, string>;
/** while the menu is open the game frame sits in its preview card (smaller, beside the setup); otherwise full screen */
function syncFrame() {
  const f = $('#frame'),
    slot = $('#menuPreview'),
    inMenu = !$('#menu').hidden;
  if (inMenu && f.parentElement !== slot) {
    slot.append(f);
    f.classList.add('in-preview');
  } else if (!inMenu && f.parentElement === slot) {
    $('#app').prepend(f);
    f.classList.remove('in-preview');
  }
}

/** show [data-online] and hide [data-offline] elements, or the reverse */
function onlineUi(on: boolean) {
  document.querySelectorAll<HTMLElement>('[data-offline]').forEach((el) => {
    el.hidden = on;
  });
  document.querySelectorAll<HTMLElement>('[data-online]').forEach((el) => {
    el.hidden = !on;
  });
}

/** first visit: First Night is the big button; afterwards it stays in the menu, smaller */
function syncFirstNight() {
  const done = store.get('firstNightDone', false),
    b = $('#firstNight');
  b.classList.toggle('btn-primary', !done);
  $('#play').classList.toggle('btn-primary', done);
  b.innerHTML = `${t('firstNight.name')}<small class="block font-sans text-xs font-normal opacity-80 short:hidden">${done ? t('menu.firstNight.again') : t('menu.firstNight.new')}</small>`;
}
/**
 * Who the wardrobe dresses: this screen's first player in the match that is on, else its seat in the room, else the
 * team and role picked in the menu.
 */
function wardrobeWearer(): { team: number; role: 'glimmer' | 'matriarch' } {
  if (match && !attract && locals.length > 0) {
    const slot = match.header.slots[locals[0].slot];
    return { team: slot.team, role: slot.role };
  }
  const seat = net?.room?.slots.find((slot) => slot.mine);
  if (seat) return { team: seat.team, role: seat.role };
  return { team: settings.team, role: settings.role };
}
/** The wardrobe's one figure: the player's own firefly (Glimmer or Matriarch, in its team's colours) in `choice`. */
function showWardrobeFigure(choice: string) {
  const wearer = wardrobeWearer();
  const picture = ren.hatPreview(resolveHat(choice), wearer.team, wearer.role);
  const figure = $<HTMLImageElement>('#wardrobeFigure');
  // no picture until the art has loaded: the choices still work without it
  figure.hidden = !picture;
  if (picture) figure.src = picture;
}
/** the wardrobe: every hat, free to wear, on shelves by season; Seasonal says what it wears today */
function renderWardrobe() {
  const today = resolveHat(SEASONAL);
  const btn = (id: string, icon: string, name: string, sub: string) =>
    `<button type="button" data-hat="${id}" aria-pressed="${options.hat === id}" class="flex min-h-14 items-center gap-2 rounded-xl border border-white/12 bg-deep px-2.5 py-1.5 text-left text-sm font-bold leading-tight text-ink hover:bg-white/5 aria-pressed:border-seed aria-pressed:bg-seed/15 focus-visible:outline-2 focus-visible:outline-seed"><span class="w-6 shrink-0 text-center text-xl" aria-hidden="true">${icon}</span><span class="min-w-0 break-words">${name}<small class="block text-[11px] font-normal text-mute">${sub}</small></span></button>`;
  const groups = [...new Set(WEARABLES.map((w) => w.group))];
  $('#wardrobe').innerHTML =
    `<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">${btn(SEASONAL, '📅', t('wardrobe.seasonal'), today === 'none' ? t('wardrobe.nothingToday') : t('wardrobe.today', { hat: hatName(today) }))}</div>` +
    groups
      .map(
        (g) =>
          `<h3 class="m-0 mt-1 text-xs font-bold tracking-wider text-mute uppercase">${hatGroupName(g)}</h3><div class="grid grid-cols-2 gap-2 sm:grid-cols-3">${WEARABLES.filter(
            (w) => w.group === g,
          )
            .map((w) => btn(w.id, w.icon, hatName(w.id), hatNote(w.id)))
            .join('')}</div>`,
      )
      .join('');
  showWardrobeFigure(options.hat);
}
/** each player's hat: this device's on its own players; in a room, every phone's and screen's players wear the hat
 *  their device picked (the relay passes it along with the slots); bots wear none */
const hats = (n: number) => {
  const mine = resolveHat(options.hat),
    room = isOnline() ? net?.room : undefined;
  return Array.from({ length: n }, (_, i) => {
    const sl = room?.slots[i];
    const hat = locals.some((l) => l.slot === i) ? mine : sl?.owner && sl.hat ? resolveHat(sl.hat) : null;
    return hat ? { hat, trail: 0 } : null;
  });
};
/** the language changed: build again everything whose text is made in code (the page's own text follows by itself) */
function redrawText() {
  mountOptions($('#optionsForm'));
  mountLanguage($('#optionsForm'));
  syncFirstNight();
  renderWardrobe();
  syncMenu();
  resetButtons();
  guide?.render();
  if (net?.room && !$('#lobby').hidden) renderRoom();
  hudKey = '';
}
function showMenu() {
  syncFirstNight();
  renderWardrobe();
  $('#menu').hidden = false;
  setOverlay('#pause', false);
  setOverlay('#end', false);
  $('#hud').hidden = true;
  setOverlay('#lobby', false);
  syncMenu();
  syncFrame();
}

function act(a: string, btn?: HTMLButtonElement) {
  if (rejoin && (a === 'restart' || a === 'roomOpen' || a === 'resumeMatch' || a === 'netStart')) {
    toast(t('toast.reconnecting'));
    return;
  }
  if (a === 'resume') {
    paused = false;
    setOverlay('#pause', false);
    last = performance.now();
  }
  if (a === 'restart') {
    setOverlay('#pause', false);
    setOverlay('#end', false);
    if (net && match === net.session) {
      // same room, same slots, same map: anyone can start it
      paused = false;
      rematchWanted = true;
      startAttract(net.room?.map);
      openLobby();
      netMsg(t('net.rematchStarting'));
      tryRematch();
    } else startMatch(lastKind);
  }
  if (a === 'roomOpen' && net) {
    setOverlay('#pause', false);
    setOverlay('#end', false);
    paused = false;
    if (isOnline() && session().ended) startAttract(net.room?.map); // the match is over: preview the room's map behind the lobby
    openLobby();
  }
  if (a === 'resumeMatch') {
    setOverlay('#lobby', false);
    $('#hud').hidden = false;
    last = performance.now();
  }
  if (a === 'swapTeams') net?.arrange('swap');
  if (a === 'shuffle') net?.arrange('shuffle');
  if (a === 'menu') {
    setOverlay('#pause', false);
    setOverlay('#end', false);
    paused = false;
    leaveRoom();
    banner('');
    startAttract();
    showMenu();
  }
  if (a === 'report') openReport();
  if (a === 'options') {
    ensureAudio();
    setOverlay('#options', true);
  }
  if (a === 'optionsClose') {
    setOverlay('#options', false);
  }
  if (a === 'advReset') resetRules();
  if (a === 'reportCancel') closeReport();
  // simple dialogs (How to play, Wardrobe): open one over the menu; closing gives focus back to its button
  if (a === 'open:wardrobeDlg') renderWardrobe(); // its figure needs the art, and the role picked since
  if (a.startsWith('open:')) setOverlay(`#${a.slice(5)}`, true);
  if (a.startsWith('close:')) setOverlay(`#${a.slice(6)}`, false);
  if (a === 'firstNight') {
    ensureAudio();
    startMatch('first');
  }
  if (a === 'replay' || a === 'clip') startReplay(a === 'clip');
  if (a === 'replayStop') stopReplay();
  if (a === 'host') {
    const n = netName();
    if (n && !hosting) {
      // the relay may ask for a check that a person is hosting: the token comes first, then the room
      hosting = true;
      netMsg(t('net.connecting'));
      void challengeToken(relayUrl()).then((token) => {
        hosting = false;
        const c = connect();
        screenKey = newScreenKey();
        c.create(n, netSize, savedStr('roomCode'), PLAYER_ID, screenKey, token);
        c.hat(resolveHat(options.hat));
      });
    }
  } // the relay keeps the last code if it is free
  if (a === 'join') {
    const n = netName();
    const code = $<HTMLInputElement>('#netCode').value.trim().toUpperCase();
    if (!n) return;
    if (code.length !== 4) {
      netMsg(t('net.codeLength'));
      return;
    }
    // a phone joins as a controller unless asked to be a screen of its own
    if (HANDHELD && !$<HTMLInputElement>('#netAsScreen').checked) {
      location.href = padLink(code);
      return;
    }
    const c = connect();
    screenKey = newScreenKey();
    c.join(code, n, 'display', undefined, screenKey, PLAYER_ID);
    c.hat(resolveHat(options.hat));
  }
  if (a === 'addPlayer') {
    const r = net?.room;
    seatName = t('room.playerN', { n: (r ? r.slots.filter((x) => x.mine && !x.phone).length : 0) + 1 });
    renderRoom();
  }
  if (a === 'watchOnly' && net?.room) {
    net.room.slots.forEach((x, i) => {
      if (x.mine) net!.claim(i);
    });
  }
  if (a === 'netStart') net?.start();
  if (a === 'invite' && net?.room) {
    // a computer joins as a screen, a phone as a controller
    const invite = new URL(location.pathname, location.origin);
    invite.searchParams.set('room', net.room.code);
    const link = invite.toString();
    copyText(link).then(
      () => {
        if (btn) btn.textContent = t('lobby.inviteCopied');
      },
      () => netMsg(t('net.shareLink', { link })),
    );
  }
  if (a === 'lobbyBack') {
    leaveRoom();
    banner('');
    if (!attract) startAttract();
    showMenu();
  }
  if (a === 'copy' && match) {
    copyText(match.ndjson()).then(
      () => {
        if (btn) btn.textContent = t('log.copied');
      },
      () => {
        if (btn) btn.textContent = t('log.copyBlocked');
      },
    );
  }
  if (a === 'download' && match) {
    const url = URL.createObjectURL(new Blob([match.ndjson()], { type: 'application/x-ndjson' }));
    const l = document.createElement('a');
    l.href = url;
    l.download = `lanternfall-${match.header.seed}-t${match.s.tick}.ndjson`;
    l.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

function pause() {
  if (rejoin) return;
  paused = true;
  setOverlay('#pause', true);
  resetButtons();
  $<HTMLButtonElement>('[data-act=resume]').focus();
}
function resetButtons() {
  document
    .querySelectorAll<HTMLButtonElement>('[data-act=copy]')
    .forEach((b) => (b.textContent = t('log.copy')));
}

// ------------------------------------------------------------------ matches
/** a fresh match seed from the platform's generator (never the sim's: the seed is an input to it) */
function newSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/** the bot match behind the menus: on the map the menu (or the room) has picked, so you can see it before playing */
function startAttract(map?: string) {
  attract = true;
  locals = [];
  ren.labels = [];
  viewerTeam = -1;
  speed = 1;
  phoneSlots = new Set();
  const seed = newSeed();
  const id = map && MAPS[map] ? map : MAPS[settings.map] ? settings.map : mapFor('random', seed);
  begin(Match.create(seed, lineup(seed, 5, [], ['silver', 'silver']), 'web', id), 0);
  if (!$('#menu').hidden) syncMenu(); // Random: the title says which map the preview landed on
}
/** switch the background preview to `map` if the menus are showing another one */
function previewMap(map: string) {
  if (attract && MAPS[map] && match?.header.map !== map) startAttract(map);
}

/**
 * `first`: First Night, the guided first match: a Dusk Glimmer at 3v3 on Night Garden, with gentle rival bots.
 */
function startMatch(kind: Kind = 'normal') {
  lastKind = kind;
  const first = kind === 'first';
  ren.labels = [];
  resetMatchFlags();
  phoneSlots = new Set(); // an offline match has no phones, whatever room this screen was in before
  $('#menu').hidden = true;
  setOverlay('#end', false);
  setOverlay('#pause', false);
  $('#hud').hidden = false;
  const seed = newSeed();
  const humans: { team: Team; role: 'matriarch' | 'glimmer'; device: string }[] = [];
  if (settings.mode === 'solo')
    humans.push({ team: settings.team, role: settings.role, device: 'kbAny|pad0|touch' });
  if (settings.mode === 'couch') {
    humans.push({ team: settings.team, role: settings.role, device: 'kb1|pad0' });
    humans.push({ team: (1 - settings.team) as Team, role: settings.role, device: 'kb2|pad1' });
  }
  if (settings.mode === 'coop') {
    // two players on one team against bots: the second takes the other role at 2v2 (one Glimmer slot), else a Glimmer
    humans.push({ team: settings.team, role: settings.role, device: 'kb1|pad0' });
    humans.push({
      team: settings.team,
      role: settings.role === 'glimmer' && settings.size === 2 ? 'matriarch' : 'glimmer',
      device: 'kb2|pad1',
    });
  }
  if (first) humans.splice(0, humans.length, { team: 0, role: 'glimmer', device: 'kbAny|pad0|touch' });
  const slots: SlotSpec[] = first
    ? lineup(seed, 3, humans, ['silver', 'bronze'])
    : lineup(seed, settings.size, humans, [settings.tier, settings.tier2]);
  if (first) for (const sl of slots) if (sl.kind === 'bot' && sl.team === 1) sl.bot = 'novice'; // rivals who play like newcomers
  {
    let nth = 0;
    for (const sl of slots) if (sl.kind === 'human') sl.pid = nth++ ? `${PLAYER_ID}-${nth}` : PLAYER_ID;
  } // a second couch player is the same device, another person
  locals = slots
    .map((s, slot) => ({ s, slot }))
    .filter(({ s }) => s.kind === 'human')
    .map(({ s, slot }) => ({ slot, devs: (s.device ?? 'kbAny').split('|') as Device[] }));
  viewerTeam = first ? 0 : settings.mode === 'solo' || settings.mode === 'coop' ? settings.team : -1;
  const map = first ? 'night_garden' : mapFor(settings.map, seed);
  // First Night teaches the shipped rules
  begin(Match.create(seed, slots, 'web', map, first ? {} : tuneOverrides()), COUNTDOWN);
  if (first) {
    guide = new FirstNight($('#guide'), locals[0].slot, (finished) => {
      if (!finished) sfx.play('kiln_claim', 0.8);
      if (finished || guide!.step >= 6) {
        store.set('firstNightDone', true);
        syncFirstNight();
      }
    });
  }
  store.set('lastSeed', seed);
}

function begin(m: Game, cd: number) {
  if (rp) {
    rp.rec?.stop();
    rp.stopAudio?.();
    rp = null;
    ren.setCaption('');
    $('#replayBar').hidden = true;
  } // a rematch started over a replay
  clearTimeout(endTimer); // the last match's end screen must never open over this one
  match = m;
  countdown = cd;
  acc = 0;
  last = performance.now();
  endPending = false;
  crashMarked = false;
  onlineUi(isOnline());
  ren.setup(m.w, m.s);
  ren.locals = locals.map((l) => l.slot);
  $('#toasts').innerHTML = '';
  tipsShown.clear();
  padNote.clear();
  stakesSeen.clear();
  input.clearLatches();
  // hats: this device's on its players, and in a room each phone's and screen's own (the wardrobe is per device)
  ren.cosmetics = hats(m.header.slots.length);
  guide?.close();
  guide = null;
  ren.guide = null;
  if (!attract && locals.length && lastKind !== 'first') tip('role', roleTip(m, locals[0].slot)); // First Night's guide teaches instead
  banner('');
  if (sfx.music) {
    sfx.music.fast = false;
    if (audioReady) sfx.music.start();
  }
}

// ------------------------------------------------------------------ gamepad menus
/** the open overlay, topmost first: a couch with only gamepads can drive every menu */
const OVERLAYS = [
  '#replayBar',
  '#rules',
  '#wardrobeDlg',
  '#advanced',
  '#options',
  '#report',
  '#end',
  '#pause',
  '#lobby',
  '#menu',
];
let padMenuPrev = 0;
function padMenus() {
  const open = OVERLAYS.map((id) => $(id)).find((el) => el && !el.hidden);
  const pads = [...(navigator.getGamepads?.() ?? [])].filter((g): g is Gamepad => !!g);
  if (!open || !pads.length) {
    padMenuPrev = 0;
    return;
  }
  let held = 0;
  for (const g of pads) {
    const b = (n: number) => !!g.buttons[n]?.pressed,
      ax = g.axes[0] ?? 0,
      ay = g.axes[1] ?? 0;
    if (b(12) || ay < -0.6) held |= 1;
    if (b(13) || ay > 0.6) held |= 2;
    if (b(14) || ax < -0.6) held |= 4;
    if (b(15) || ax > 0.6) held |= 8;
    if (b(0)) held |= 16;
    if (b(1)) held |= 32;
  }
  const pressed = held & ~padMenuPrev;
  padMenuPrev = held;
  if (!pressed) return;
  const items = [...open.querySelectorAll<HTMLElement>('button, input, summary')].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null && !el.closest('[hidden]'),
  );
  if (!items.length) return;
  const cur = items.indexOf(document.activeElement as HTMLElement);
  // nothing focused yet: start on the main button (Play, Resume, Rematch...)
  if (cur < 0) {
    const primary = items.find((el) => el.classList.contains('btn-primary')) ?? items[0];
    primary.focus();
    return;
  }
  const focus = (i: number) => {
    const el = items[(i + items.length) % items.length];
    el.focus();
    el.scrollIntoView({ block: 'nearest' });
  };
  const range =
    document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'range'
      ? document.activeElement
      : null;
  if (range && pressed & 12) {
    // one step of the slider's own (volume moves by 5, a rule by its knob's step)
    if (pressed & 8) range.stepUp();
    else range.stepDown();
    range.dispatchEvent(new Event('input'));
    return;
  }
  if (pressed & 5) focus(cur - 1);
  else if (pressed & 10) focus(cur + 1);
  else if (pressed & 16) items[cur].click();
  else if (pressed & 32) input.onKey('Escape');
}

// ------------------------------------------------------------------ loop
function frame(now: number) {
  requestAnimationFrame(frame);
  syncFrame();
  padMenus();
  if (rp) {
    replayFrame(now);
    return;
  }
  if (!match || filming) return;
  advance(now);
  ren.draw(match.s, paused ? 1 : acc / TICK_MS, viewerTeam);
  hud();
  debugOverlay();
  if (sfx.music) {
    // the music builds with the closest race; the menus' background match stays calm
    const pr = progress(match.s, match.w);
    sfx.music.intensity = attract
      ? 0.1
      : Math.max(
          ...pr.flatMap((p) => [p.snuff, p.harvest, p.procession, p.constellation]),
          match.s.cTeam >= 0 ? 0.9 : 0,
        );
    sfx.music.dark = isDark(match.s, match.w);
  }
  syncTouch();
}

/** run the ticks that are due at `now`. Shared by the drawn frame and the hidden-tab ticker; time is only ever spent once. */
function advance(now: number) {
  if (!match) return;
  // the room's socket dropped: the session has nobody to talk to, so it waits for the rejoin (which replaces it)
  if (rejoin) {
    last = now;
    acc = 0;
    return;
  }
  // Game speed (Options): offline matches can run slower than real time; the ticks are the same, only the clock stretches
  const slow = !isOnline() && !attract && !watchingBots() ? options.speed : 1;
  acc += Math.min(now - last, 250) * slow;
  last = now;
  // an online match never stops for a menu: the other players are still playing
  const hold = paused && !isOnline();
  let steps = hold ? 0 : Math.floor(acc / TICK_MS);
  acc -= steps * TICK_MS;
  if (hold) acc = 0;
  if (steps && isOnline() && session().catchUp()) steps++;
  for (let i = 0; i < steps * (attract ? 1 : speed); i++) tick();
  // joined mid-match: replay the match so far as fast as this device allows, ~30 ms a frame
  if (isOnline() && countdown === 0 && session().behind() > 30) {
    if (!catching) {
      catching = true;
      banner(t('banner.catchingUp'));
    }
    const t0 = performance.now();
    while (session().behind() > 0 && performance.now() - t0 < 30) tick();
  } else if (catching && isOnline() && session().behind() === 0) {
    catching = false;
    banner('');
    if (rejoined) toast(t('toast.reconnected'));
    else if ($('#lobby').hidden) toast(t('toast.caughtUp'));
    else netMsg(t('net.caughtUp'));
  }
}

// A hidden tab gets no animation frames, so an online match would stop sending this screen's inputs (its own players'
// and its phones') and every other screen would stall waiting for them. While hidden, a worker's timer runs the ticks
// instead (page timers are throttled to 1 Hz in a hidden tab; a worker's are not). Nothing is drawn. Frames and this
// ticker never both run: frames stop while hidden, the ticker checks document.hidden, and both go through advance(),
// which spends wall-clock time once.
{
  const bgTick = () => {
    if (document.hidden && match && !filming && !rp && isOnline() && !session().ended)
      advance(performance.now());
  };
  let worker: Worker | null = null,
    timer = 0;
  const run = (on: boolean) => {
    clearInterval(timer);
    if (on && !worker) {
      try {
        worker = new Worker(
          URL.createObjectURL(
            new Blob(
              ['let t;onmessage=(e)=>{clearInterval(t);if(e.data)t=setInterval(()=>postMessage(0),16)}'],
              { type: 'text/javascript' },
            ),
          ),
        );
        worker.onmessage = bgTick;
        worker.onerror = () => {
          worker = null;
          if (document.hidden) timer = window.setInterval(bgTick, TICK_MS);
        };
      } catch {
        worker = null;
      }
    }
    if (worker) worker.postMessage(on ? 1 : 0);
    else if (on) timer = window.setInterval(bgTick, TICK_MS); // no workers here: a throttled timer still beats none
  };
  document.addEventListener('visibilitychange', () => run(document.hidden && isOnline()));
}

function tick() {
  const m = match!;
  // pause from gamepad start
  for (const l of locals)
    if (input.read(l.devs.filter((d) => d.startsWith('pad'))) & B.START && !paused && !endShown && !attract) {
      pause();
      return;
    }
  if (countdown > 0) {
    if (countdown % 60 === 0) {
      banner(String(countdown / 60));
      sfx.play('countdown_tick');
    }
    if (--countdown === 0) {
      banner(t('banner.go'), 600);
      sfx.play('countdown_go');
    }
    return;
  }
  const online = isOnline();
  if (!online && m.s.winner >= 0) {
    if (attract && m.s.tick > m.s.endTick + 300) startAttract();
    return;
  }
  ren.capture(m.s);
  const typing = !$('#report').hidden;
  const masks = new Map(
    locals.map((l) => {
      let mk = paused || typing ? 0 : input.read(l.devs);
      if (options.toggleHold) {
        const p = m.s.players[l.slot];
        mk = input.toggle(l.slot, mk, p.form === 'glimmer' || p.form === 'gossamer', p.onGround);
      }
      return [l.slot, mk];
    }),
  );
  input.endTick();
  const ev = m.tick((slot) => masks.get(slot) ?? (phoneSlots.has(slot) ? padMask(slot) : 0));
  if (filming) filmEv.push(...ev);
  if (!catching) ren.events(ev, m.s);
  if (guide) {
    guide.events(ev);
    ren.guide = guide.target(m.s, m.w);
  }
  if (online && phoneSlots.size) padFeedback(ev);

  if (!attract && !catching) {
    sfx.events(
      ev,
      new Set([...locals.map((l) => l.slot), ...phoneSlots]),
      viewerTeam < 0 ? null : m.s.winner === viewerTeam,
      m.s,
      socketsFor(m.w, m.s.players, 0),
    );
    stakes();
    narrate(ev);
    tipsForTick();
  }
  // online, a win only counts once every player's inputs up to it have arrived (no rollback can undo it)
  const over = online ? session().ended : m.s.winner >= 0;
  if (over && !attract && !endPending && !filming) {
    endPending = true;
    saveLog(m);
    shareLog(m);
    endTimer = window.setTimeout(() => showEnd(m), 1600);
  }
}

// ------------------------------------------------------------------ HUD & messages
const ICON = {
  snuff: 'ui/icon_win_snuff.svg',
  harvest: 'ui/icon_win_harvest.svg',
  procession: 'ui/icon_win_procession.svg',
  constellation: 'ui/icon_win_constellation.svg',
};
const COLORS = ['var(--color-dusk)', 'var(--color-dawn)'];
/** stands in for the room code while a sentence around it is escaped; the badge then takes its place */
const CODE_SLOT = '\u0001';
/** the line under the clock: a constellation counting down, else the phase of the night */
function hudLine(m: Game): string {
  const s = m.s,
    w = m.w;
  if (s.cTeam >= 0) {
    const seconds = Math.ceil((holdFor(w, s.players, s.cTeam) - s.cT) / 60);
    return t('hud.constellation', { team: teamName(s.cTeam), seconds });
  }
  if (s.tick >= w.tun.daybreak) return t('hud.overtime');
  if (s.tick >= w.tun.moonsetStart) return t('hud.moonset', { time: fmtTime(w.tun.daybreak) });
  if (watchingBots() && !filming) return t('hud.watching', { speed });
  return '';
}
let hudKey = '';
function hud() {
  const m = match!;
  if ($('#hud').hidden) return;
  const s = m.s,
    w = m.w;
  const pr = progress(s, w);
  const secs = Math.floor(s.tick / 60);
  const key = `${secs}|${s.wicks}|${s.hearth}|${s.stones.map((x) => x.owner)}|${Math.round(s.beetle.x / 2560)}|${s.cTeam}|${Math.floor(s.cT / 60)}`;
  if (key === hudKey) return;
  hudKey = key;
  $('#clock').textContent = fmtTime(s.tick);
  const subText = hudLine(m);
  // in a room the code is always up there, as a badge: phones can join (and take over a bot) at any time
  const code = isOnline() && !filming ? net!.room?.code : undefined;
  const badge = `<b class="rounded-[.3cqw] bg-seed px-[.4cqw] font-display tracking-[.15em] text-deep">${esc(code ?? '')}</b>`;
  const joinWith = `<span class="whitespace-nowrap">${esc(t('hud.joinCode', { code: CODE_SLOT })).replace(CODE_SLOT, badge)}</span>`;
  $('#sub').innerHTML = (code ? `${joinWith}${subText ? ' · ' : ''}` : '') + esc(subText);
  document.querySelectorAll<HTMLElement>('#hud .side').forEach((el) => {
    const team = Number(el.dataset.team);
    el.querySelector('.wicks')!.innerHTML = Array.from(
      { length: wicksFor(w, s.players, team) },
      (_, i) =>
        `<img class="h-[1.95cqw] w-[1.3cqw]" src="ui/${i < s.wicks[team] ? 'wick_lit' : 'wick_out'}.svg" alt="">`,
    ).join('');
    const p = pr[team];
    const race = (k: keyof typeof ICON, v: number, label: string) =>
      `<span class="flex items-center gap-[.3cqw] whitespace-nowrap font-display text-[clamp(9px,1.15cqw,17px)] font-semibold${v >= 0.75 ? ' text-seed' : ''}" title="${t(`race.${k}.name`)}"><img class="size-[1.6cqw] opacity-90" src="${ICON[k]}" alt="${t(`race.${k}.name`)}"><span class="h-[.55cqw] w-[4.2cqw] overflow-hidden rounded-full bg-[#1b2d36] @max-3xl:hidden"><i class="block h-full" style="width:${Math.round(v * 100)}%;background:${COLORS[team]}"></i></span>${label}</span>`;
    el.querySelector('.races')!.innerHTML = [
      race('harvest', p.harvest, `${s.hearth[team]}/${socketsFor(w, s.players, team)}`),
      race('procession', p.procession, `${Math.round(p.procession * 100)}%`),
      race('constellation', p.constellation, `${s.stones.filter((x) => x.owner === team).length}/3`),
    ].join('');
  });
}

/** an input mask as letters, in bit order (src/sim/bits.ts): `LR..J.....` style, '.' for a bit that is up */
const MASK_KEYS: [number, string][] = [
  [B.L, 'L'],
  [B.R, 'R'],
  [B.U, 'U'],
  [B.D, 'D'],
  [B.JUMP, 'J'],
  [B.ACT, 'A'],
  [B.PING, 'P'],
  [B.AL, '←'],
  [B.AR, '→'],
  [B.AU, '↑'],
  [B.AD, '↓'],
];
const maskText = (b: number) => MASK_KEYS.map(([bit, ch]) => (b & bit ? ch : '.')).join('');
/** the F1 overlay (AGENTS.md §5): tick, state hash, rollback depth, each slot's input mask and its bot's intent. Every
 *  frame, so the tick and hash on screen are the ones being drawn (the hitboxes are the renderer's: ren.debug). */
let debugTick = -1;
function debugOverlay() {
  const m = match;
  if (!ren.debug || !m || m.s.tick === debugTick) return;
  const s = m.s;
  debugTick = s.tick;
  const ns = isOnline() ? session().stats : null;
  $('#debug').textContent =
    `v${BUILD_LABEL} · tick ${s.tick} hash ${hashState(s)}\n` +
    (ns
      ? `net: confirmed ${ns.confirmed} · rollbacks ${ns.rollbacks} (max depth ${ns.maxDepth}) · stalls ${ns.stalls} · ahead ${ns.advantage}\n`
      : 'net: local (no rollback)\n') +
    s.players
      .map((p, i) => {
        const b = m.bots[i];
        return `${String(i).padStart(2)} ${TEAM[p.team].padEnd(4)} ${p.form.padEnd(9)} ${maskText(p.prev)} ${b ? `${b.p.id}: ${b.intent}` : 'HUMAN'}`;
      })
      .join('\n');
}

let bannerTimer = 0;
function banner(text: string, ms = 0, small = '') {
  if (filming) return; // the film draws its own titles
  const b = $('#banner');
  b.innerHTML = text
    ? `${text}${small ? `<small class="block font-display text-[clamp(13px,1.6cqw,28px)] font-semibold opacity-90">${small}</small>` : ''}`
    : '';
  b.classList.toggle('opacity-100', !!text);
  clearTimeout(bannerTimer);
  if (ms) bannerTimer = window.setTimeout(() => b.classList.remove('opacity-100'), ms);
}
/** `wrap`: let a longer line wrap instead of being cut off */
function toast(text: string, team = -1, wrap = false) {
  if (filming) return; // timed by the wall clock; the film draws its own feed
  const t = document.createElement('div');
  t.className = `max-w-full ${wrap ? 'rounded-2xl text-center' : 'truncate rounded-full'} bg-[#040a10]/75 px-[1cqw] py-[.15cqw] font-display text-[clamp(calc(10px*var(--ui,1)),calc(1.05cqw*var(--ui,1)),calc(17px*var(--ui,1)))] font-semibold animate-toast ${team === 0 ? 'text-dusk' : team === 1 ? 'text-dawn' : 'text-ink'}`;
  t.textContent = text;
  const box = $('#toasts');
  box.prepend(t);
  while (box.children.length > 3) box.lastElementChild!.remove();
  setTimeout(() => t.remove(), 3300);
}
/** One-time explanations for the local player, shown in the same feed but wrapped and kept longer. */
const tipsShown = new Set<string>();
/** `slot`: the player it is for. A phone player gets it on their phone (once per player); everyone at this screen shares the screen's feed. */
function tip(key: string, text: string, slot = -1) {
  if (watchingBots()) return;
  if (phoneSlots.has(slot)) {
    if (!tipsShown.has(`${slot}:${key}`)) {
      tipsShown.add(`${slot}:${key}`);
      padNote.set(slot, text);
    }
    return;
  }
  if (tipsShown.has(key)) return;
  tipsShown.add(key);
  const t = document.createElement('div');
  t.className =
    'max-w-full rounded-2xl border border-seed/40 bg-[#040a10]/85 px-[1cqw] py-[.3cqw] text-center font-sans text-[clamp(calc(10px*var(--ui,1)),calc(1cqw*var(--ui,1)),calc(16px*var(--ui,1)))] leading-snug text-ink animate-[toast_7s_ease_forwards]';
  t.textContent = text;
  const box = $('#toasts');
  box.prepend(t);
  while (box.children.length > 3) box.lastElementChild!.remove();
  setTimeout(() => t.remove(), 7100);
}
/** ticks -> seconds for player-facing text (3.5, 12) */
const secs = (ticks: number) => String(Math.round(ticks / 30) / 2);
/** the rules text in the menu quotes tuning numbers: its placeholders are filled from data/tuning.json so they never drift */
function fillRuleNumbers() {
  const t = compileTuning(tuningJson);
  const v: Record<string, string> = {
    wicks: String(t.wicks),
    bigWicks: String(t.bigWicks),
    bigTeam: `${t.bigTeam}v${t.bigTeam}`,
    midWicks: String(t.midWicks),
    midTeam: `${t.midTeam}v${t.midTeam}`,
    sockets: `${Math.round(t.socketsBase + t.socketsPer)}–${Math.round(t.socketsBase + 4 * t.socketsPer)}`,
    light: secs(t.stoneLight),
    hold: `${secs(t.stoneHold - 2 * t.stoneHoldLess)}–${secs(t.stoneHold + t.stoneHoldLess)}`,
    moonset: fmtTime(t.moonsetStart),
    daybreak: fmtTime(t.daybreak),
  };
  setPageVars(v);
}
fillRuleNumbers();
function roleTip(m: Game, slot: number) {
  if (m.header.slots[slot].role !== 'matriarch') return t('tip.role.glimmer');
  return t('tip.role.matriarch', { count: wicksFor(m.w, m.s.players, m.s.players[slot].team) });
}
function tipsForTick() {
  const m = match!;
  const s = m.s;
  for (const slot of [...locals.map((l) => l.slot), ...phoneSlots]) {
    const p = s.players[slot];
    if (!p.alive) continue;
    if (phoneSlots.has(slot)) tip('role', roleTip(m, slot), slot);
    const onStone = s.stones.some(
      (st) =>
        st.progTeam === p.team &&
        st.prog > 0 &&
        Math.abs(st.x - p.x) < 40 * 256 &&
        Math.abs(st.y - p.y) < 30 * 256,
    );
    if (onStone) {
      const light = secs(m.w.tun.stoneLight);
      tip('stone', t('tip.stone', { light, hold: secs(holdFor(m.w, s.players, p.team)) }), slot);
    }
    if (p.carrying) tip('seed', t('tip.seed', { sockets: socketsFor(m.w, s.players, p.team) }), slot);
    if (p.riding) tip('ride', t('tip.ride'), slot);
  }
}
/** a team's name in the player's language */
const teamName = (team: number) => t(team === 0 ? 'team.0' : 'team.1');
/** a role's name in the player's language */
const roleName = (role: string) => t(role === 'matriarch' ? 'role.matriarch' : 'role.glimmer');
/**
 * "They're about to win!": the moment a race nears its finish the whole room hears it, sees it in the event feed, and the
 * phones of the team about to lose buzz. This is how new players learn the four races matter (and how comebacks start).
 */
const stakesSeen = new Set<string>();
function stakes() {
  const m = match!,
    s = m.s,
    w = m.w;
  if (s.winner >= 0) return;
  for (const team of [0, 1] as const) {
    const foe = 1 - team,
      who = teamName(team);
    const raise = (key: string, text: string) => {
      if (stakesSeen.has(key)) return;
      stakesSeen.add(key);
      toast(text, team, true);
      sfx.play('alert', 0.8);
      sfx.music?.duck(0.55, 0.6);
      for (const i of phoneSlots)
        if (s.players[i].team === foe) padBuzz.set(i, Math.max(padBuzz.get(i) ?? 0, 160));
    };
    const full = socketsFor(w, s.players, team);
    if (s.hearth[team] >= full - 5)
      raise(`h${team}`, t('stakes.hearth', { team: who, count: full - s.hearth[team] }));
    const proc = progress(s, w)[team].procession;
    if (proc >= 0.8 && s.beetle.rider >= 0 && s.players[s.beetle.rider].team === team)
      raise(`p${team}`, t('stakes.beetle', { team: who }));
    if (s.wicks[foe] === 1) raise(`s${team}`, t('stakes.wick', { foe: teamName(foe), team: who }));
    if (s.cTeam === team) raise(`c${team}`, t('stakes.stones', { team: who, light: secs(w.tun.stoneLight) }));
    else stakesSeen.delete(`c${team}`); // a constellation can be broken and rebuilt: warn every time
  }
}
/** a player with no name on screen: "A Dusk Ember" */
function anonName(slot: number): string {
  const player = match!.s.players[slot];
  const form = player.form === 'glimmer' || player.form === 'gossamer' ? player.form : 'ember';
  return t('who.anon', { team: teamName(player.team), form: t(`form.${form}`) });
}
const this_name = (slot: number) => ren.labels[slot] ?? anonName(slot);
function narrate(ev: Ev[]) {
  const s = match!.s;
  const you = (slot: number) => locals.some((l) => l.slot === slot) || phoneSlots.has(slot);
  /** a message for one player: on their phone if they play on one, else in this screen's feed */
  const say = (slot: number, text: string, team = -1) => {
    if (phoneSlots.has(slot)) padNote.set(slot, text);
    else toast(text, team);
  };
  for (const e of ev) {
    const team = (slot: number) => s.players[slot].team;
    switch (e.e) {
      case 'kiln_claimed': {
        const kiln = t(`kiln.${s.kilns[e.kiln as number].type}`);
        toast(t('feed.kilnClaimed', { team: evTeamName(e.team), kiln }), evTeam(e.team));
        break;
      }
      case 'whiff':
        if (you(e.slot as number)) tip('whiff', t('tip.whiff'), e.slot as number);
        break;
      case 'stone_lit':
        toast(t('feed.stoneLit', { team: evTeamName(e.team) }), evTeam(e.team));
        break;
      case 'wick_lost':
        toast(t('feed.wickLost', { team: evTeamName(e.team), count: e.left as number }), evTeam(e.team));
        break;
      case 'beetle_mount': {
        const rider = e.slot as number;
        const mine = locals.some((l) => l.slot === rider);
        toast(t(mine ? 'feed.rideYou' : 'feed.ride', { team: teamName(team(rider)) }), team(rider));
        break;
      }
      case 'transform':
        if (you(e.slot as number)) transformTip(e);
        break;
      case 'kill':
        if (you(e.victim as number)) {
          const cause = tKey(`cause.${e.cause}`, undefined, String(e.cause));
          say(e.victim as number, t('feed.killed', { cause }));
        }
        break;
      case 'moonset':
        banner(t('banner.moonset'), 2200, t('banner.moonsetNote'));
        break;
      case 'overtime':
        banner(t('banner.overtime'), 2200, t('banner.overtimeNote'));
        break;
      case 'ping':
        pingText(e, you, say);
        break;
      case 'ping_end':
        if (you(e.slot as number) && e.why === 'expired')
          say(e.slot as number, t('ping.expired'), team(e.slot as number));
        break;
      case 'report':
        if (you(e.slot as number)) say(e.slot as number, t('report.marked', { time: fmtTime(s.tick) }));
        break;
    }
  }
}
/** an event's team ('dusk' or 'dawn') as a team number, and as its name in the player's language */
const evTeam = (team: unknown) => (team === 'dusk' ? 0 : 1);
const evTeamName = (team: unknown) => teamName(evTeam(team));
/** the one-time explanation a player gets when a kiln changes them */
function transformTip(e: Ev) {
  const slot = e.slot as number;
  const seen = (key: string) => tipsShown.has(key) || tipsShown.has(`${slot}:${key}`);
  if (e.form === 'gossamer') {
    tip('gossamer', t('tip.gossamer'), slot);
    return;
  }
  if (e.swift && seen('ember')) {
    tip('swift-ember', t('tip.swiftEmber'), slot);
    return;
  }
  const form = t(e.form === 'lance' ? 'form.lance' : 'form.flare');
  tip('ember', t(e.swift ? 'tip.emberSwift' : 'tip.ember', { form }), slot);
}
/** a ping, told to the Glimmer who sent it and to a Matriarch played on this screen */
function pingText(
  e: Ev,
  you: (slot: number) => boolean,
  say: (slot: number, text: string, team?: number) => void,
) {
  const s = match!.s;
  const slot = e.slot as number;
  const team = s.players[slot].team;
  if (you(slot)) {
    const why = tKey(`busy.${e.busy}`, undefined, String(e.busy));
    const text = e.busy ? t('ping.busy', { why }) : e.auto ? t('ping.auto') : t('ping.sent');
    say(slot, text, team);
    return;
  }
  const queenIsYou = s.players.some((q) => q.team === team && q.form === 'matriarch' && you(q.slot));
  if (queenIsYou) toast(t(e.auto ? 'ping.waiting' : 'ping.needsYou', { name: this_name(slot) }), team);
}

/** how the match was won, as the last part of an `end.sub.<reason>` key: a race, or how daybreak settled it */
function endReason(m: Game) {
  const s = m.s;
  if (s.winBy === '') return 'daybreak'; // never shown: the end screen only opens on a win
  if (s.winBy !== 'daybreak') return s.winBy;
  if (s.endTick >= m.w.tun.daybreak + m.w.tun.overtime) return 'coinToss';
  return s.endTick > m.w.tun.daybreak ? 'overtime' : 'daybreak';
}

function showEnd(m: Game) {
  if (match !== m || attract) return; // that match is gone (menu, restart, rematch) since its end was scheduled
  const s = m.s;
  endShown = true;
  banner('');
  guide?.close();
  const win = s.winner as Team;
  $<HTMLImageElement>('#endCrest').src = `ui/crest_${TEAM[win]}.svg`;
  const titleKey = viewerTeam < 0 ? 'end.title' : win === viewerTeam ? 'end.titleWin' : 'end.titleLose';
  $('#endTitle').textContent = t(titleKey, { team: teamName(win) });
  $('#endSub').textContent = t(`end.sub.${endReason(m)}`, { team: teamName(win), time: fmtTime(s.tick) });
  const count = (f: (l: Record<string, unknown>) => boolean) =>
    [0, 1].map(
      (t) =>
        m.log.filter(
          (l) =>
            l.t === 'ev' &&
            f(l as Record<string, unknown>) &&
            (l as Record<string, unknown>).team === TEAM[t],
        ).length,
    );
  const kills = [0, 1].map(
    (t) =>
      m.log.filter(
        (l) =>
          l.t === 'ev' &&
          (l as Record<string, unknown>).e === 'kill' &&
          s.players[(l as Record<string, unknown>).by as number]?.team === t,
      ).length,
  );
  const deps = count((l) => l.e === 'deposit');
  const stones = count((l) => l.e === 'stone_lit');
  const statRow = (label: string, values: number[]) =>
    `<tr><th>${esc(label)}</th><td>${values[0]}</td><td>${values[1]}</td></tr>`;
  $('#endStats').innerHTML =
    `<tr><th></th><th style="color:var(--color-dusk)">${esc(teamName(0))}</th><th style="color:var(--color-dawn)">${esc(teamName(1))}</th></tr>` +
    statRow(t('end.stat.takedowns'), kills) +
    statRow(t('end.stat.deposits'), deps) +
    statRow(t('end.stat.stones'), stones) +
    statRow(t('end.stat.wicks'), s.wicks);
  // awards: everyone who earned one gets a line, MVP first (from the log's events: src/client/awards.ts)
  const mineSlots = new Set([...locals.map((l) => l.slot), ...phoneSlots]);
  const nameOf = (slot: number) => {
    const sl = m.header.slots[slot],
      p = s.players[slot];
    const label = ren.labels[slot];
    if (label) return label;
    const team = teamName(p.team);
    const base =
      sl.role === 'matriarch'
        ? t('who.role', { team, role: roleName(sl.role) })
        : t('who.glimmerN', { team, n: p.idx + 1 });
    return locals.some((l) => l.slot === slot) ? t('who.you', { name: base }) : base;
  };
  const list = awards(m.log, m.header.slots, win);
  $('#endAwards').innerHTML = list
    .map(
      (a) =>
        `<li class="flex items-center gap-2 rounded-xl bg-deep px-3 py-1.5 text-left${mineSlots.has(a.slot) ? ' ring-2 ring-seed/70' : ''}"><span class="text-xl" aria-hidden="true">${a.icon}</span><span class="min-w-0 flex-1"><b class="font-display text-ink">${esc(a.title)}</b> <span style="color:${COLORS[s.players[a.slot].team]}">${esc(nameOf(a.slot))}</span><small class="block text-mute">${esc(a.why)}</small></span></li>`,
    )
    .join('');
  resetButtons();
  setOverlay('#lobby', false); // the match may end while this screen has the room open over it
  $('#endNote').textContent = isOnline() ? t('end.rematchNote') : '';
  setOverlay('#end', true);
  $<HTMLButtonElement>('#end [data-act=restart]').focus({ preventScroll: true });
}

// ------------------------------------------------------------------ instant replay and clips
/** the last seconds of the finished match, rebuilt from its log (inputs only, so it is exact), the finish in slow motion */
let rp: {
  r: Replayer;
  end: number;
  acc: number;
  last: number;
  hold: number;
  rec: MediaRecorder | null;
  chunks: Blob[];
  stopAudio?: () => void;
} | null = null;
const REPLAY_TICKS = 60 * 8;
function startReplay(record: boolean) {
  const m = match;
  if (!m || rp) return;
  const r = new Replayer(parseLog(m.ndjson()));
  const end = m.s.endTick || m.s.tick;
  r.seek(Math.max(0, end - REPLAY_TICKS));
  ren.setup(r.w, r.s);
  ren.locals = locals.map((l) => l.slot);
  const win = m.s.winner;
  const race = m.s.winBy ? t(`race.${m.s.winBy}.name`) : '';
  ren.setCaption(win >= 0 ? t('replay.captionWin', { team: teamName(win), race }) : t('replay.caption'));
  setOverlay('#end', false);
  $('#hud').hidden = true;
  $('#replayBar').hidden = false;
  let rec: MediaRecorder | null = null;
  const chunks: Blob[] = [];
  let stopAudio: (() => void) | undefined;
  if (record && typeof MediaRecorder !== 'undefined') {
    const type = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    const stream = (ren.app.canvas as HTMLCanvasElement).captureStream(60);
    const a = sfx.capture();
    if (a) {
      for (const t of a.stream.getAudioTracks()) stream.addTrack(t);
      stopAudio = a.stop;
    }
    try {
      rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 6e6 } : undefined);
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.start(250);
    } catch {
      rec = null;
    }
  }
  const replayMsg = rec ? 'replay.recording' : record ? 'replay.noRecord' : 'replay.instant';
  $('#replayMsg').textContent = t(replayMsg);
  rp = { r, end, acc: 0, last: performance.now(), hold: 0, rec, chunks, stopAudio };
}
function replayFrame(now: number) {
  const p = rp!;
  const slowmo = p.r.s.tick >= p.end - 90 && !options.reduceMotion; // the last second and a half at a third of the speed
  p.acc += Math.min(now - p.last, 250) * (slowmo ? 0.35 : 1);
  p.last = now;
  while (p.acc >= TICK_MS) {
    p.acc -= TICK_MS;
    if (p.r.s.winner >= 0 || p.r.s.tick >= p.end) {
      p.hold++;
      continue;
    }
    ren.capture(p.r.s);
    const ev = p.r.stepOnce();
    ren.events(ev, p.r.s);
    if (audioReady)
      sfx.events(
        ev.filter((e) => e.e !== 'win'),
        new Set(locals.map((l) => l.slot)),
        null,
        p.r.s,
        socketsFor(p.r.w, p.r.s.players, 0),
      );
  }
  ren.draw(p.r.s, p.acc / TICK_MS, viewerTeam);
  if (p.hold > 100) stopReplay();
}
function stopReplay() {
  const p = rp;
  if (!p) return;
  rp = null;
  ren.setCaption('');
  $('#replayBar').hidden = true;
  if (p.rec) {
    const rec = p.rec;
    rec.onstop = () => {
      p.stopAudio?.();
      const blob = new Blob(p.chunks, { type: rec.mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob),
        l = document.createElement('a');
      l.href = url;
      l.download = `lanternfall-clip-${match?.header.seed ?? 0}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
      l.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      $('#endNote').textContent = t('end.clipSaved');
    };
    rec.stop();
  }
  if (match) {
    ren.setup(match.w, match.s);
    ren.locals = locals.map((l) => l.slot);
  }
  setOverlay('#end', true);
  last = performance.now();
  $<HTMLButtonElement>('#end [data-act=restart]').focus({ preventScroll: true });
}

function saveLog(m: Game) {
  const logs = store.get<string[]>('logs', []);
  logs.unshift(m.ndjson());
  store.set('logs', logs.slice(0, 3));
}

/** opt-in: send the finished log to the relay so balance work sees real matches (AGENTS.md §6) */
function shareLog(m: Game) {
  if (!settings.share) return;
  void uploadLog(httpBase(), m.ndjson()).then((id) => {
    if (id && endShown)
      $('#endNote').textContent = `${$('#endNote').textContent} ${t('end.logShared')}`.trim();
  });
}

// ------------------------------------------------------------------ report a problem (F8, pause menu)
let reportPaused = false;
function openReport() {
  if (!match || attract || !$('#report').hidden) return; // a TV with only phones, or a bots-only match, can report too
  reportPaused = paused;
  paused = true;
  $<HTMLTextAreaElement>('#reportNote').value = '';
  setOverlay('#report', true);
  $<HTMLTextAreaElement>('#reportNote').focus();
}
function closeReport() {
  setOverlay('#report', false);
  paused = reportPaused && !$('#pause').hidden;
  last = performance.now();
}
function sendReport(note: string) {
  const m = match;
  if (!m || attract) return;
  const l = locals[0] as Local | undefined,
    slot = l?.slot ?? -1; // -1: nobody plays on this screen (a TV, Watch)
  // exactly one marker per report, note included. Online the relay writes it (its canonical log is saved at once) and
  // sends the same line to every screen, this one too; offline, or with the room's socket down, it is written here.
  if (isOnline() && !net!.closed) net!.report(note, slot);
  else m.mark(slot, 'report', note);
  if (settings.share) void uploadLog(httpBase(), m.ndjson());
  if (!isOnline()) toast(t(settings.share ? 'report.thanksShared' : 'report.thanksSaved'));
}

// crashes (AGENTS.md §6): an uncaught error or rejection during a match leaves a `crash` marker with its stack in the
// match log, sent under the same rules as a report (the relay's copy when online, an upload only if sharing is on).
// The stack is code locations only: page URLs are cut down to file names, so no query string or host travels.
function crashMark(err: unknown) {
  const m = match;
  if (!m || attract || crashMarked) return;
  crashMarked = true;
  try {
    const head = err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      stack = err instanceof Error ? (err.stack ?? '') : '';
    const raw = stack.startsWith(head) ? stack : `${head}\n${stack}`; // some browsers repeat the message in the stack
    const note = raw
      .replace(/(?:https?|file|blob):[^\s)]*\/([^/\s)?#]*)(?:[?#][^\s):]*)?/g, '$1')
      .slice(0, 1500);
    if (isOnline() && !net!.closed) net!.report(note, -1, 'crash');
    else m.mark(-1, 'crash', note); // one marker, as for a report
    if (settings.share) void uploadLog(httpBase(), m.ndjson());
  } catch {
    /* reporting a crash must never be one */
  }
}
addEventListener('error', (e) => crashMark(e.error ?? e.message));
addEventListener('unhandledrejection', (e) => crashMark(e.reason));

// ------------------------------------------------------------------ rooms (docs/GDD.md §12)
// A room holds screens and phones. Every screen runs the same match in lockstep (rollback). Each screen sends the
// input of its own players (keyboard, gamepads) and of the phones attached to it; phones look at a screen.
/** the player the next free slot you tap goes to: you by default, or a player added on this screen */
let seatName = '';

function netMsg(text: string) {
  $('#netMsg').textContent = text;
}
function netName(): string {
  const v = $<HTMLInputElement>('#netName').value.trim().slice(0, 16);
  if (!v) {
    netMsg(t('net.pickName'));
    $<HTMLInputElement>('#netName').focus();
    return '';
  }
  store.set('name', v);
  return v;
}

/** the controller page for a room: phones that open it attach to `display`. Uses the LAN address when this page is on localhost.
 *  It always names the relay, so a phone reaches the same one this screen uses (same origin, :8787 in dev, or a custom URL). */
function padLink(code: string, display?: number, lan?: string): string {
  const u = new URL('pad.html', location.href);
  u.search = '';
  u.hash = '';
  const local = (h: string) => ['localhost', '127.0.0.1', '[::1]'].includes(h);
  if (local(u.hostname) && lan) u.hostname = lan;
  u.searchParams.set('room', code);
  if (display) u.searchParams.set('d', String(display));
  const r = new URL(relayUrl());
  if (local(r.hostname) && lan) r.hostname = lan;
  u.searchParams.set('relay', r.toString());
  return u.toString();
}

function bindLobby() {
  const url = $<HTMLInputElement>('#netUrl');
  url.value = relayUrl();
  url.addEventListener('change', () => {
    store.set('relay', url.value.trim() === DEFAULT_RELAY ? '' : url.value.trim());
  });
  $<HTMLInputElement>('#netName').value = savedStr('name');
  $('#asScreenRow').hidden = !HANDHELD;
  const code = new URLSearchParams(location.search).get('room');
  if (code) {
    $<HTMLInputElement>('#netCode').value = code.toUpperCase().slice(0, 4);
    settings.mode = 'room';
  }
  document.querySelectorAll<HTMLElement>('[data-net]').forEach((seg) =>
    seg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || b.disabled) return;
      const v = Number(b.dataset.v);
      if (seg.dataset.net === 'roomMap') {
        net?.map(b.dataset.v!);
        return;
      }
      if (seg.dataset.net === 'size') {
        netSize = v;
        seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      } else net?.size(v);
    }),
  );
  $('#slots').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-slot]');
    const r = net?.room;
    if (!b || !r) return;
    const i = Number(b.dataset.slot),
      sl = r.slots[i];
    if (sl.mine)
      net!.claim(i); // give it back
    else if (!sl.owner) net!.claim(i, seatName || savedStr('name') || t('room.defaultName')); // seat (or move) a player of this screen
  });
  $('#reportForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const note = $<HTMLTextAreaElement>('#reportNote').value.trim();
    closeReport();
    sendReport(note);
  });
}

function openLobby() {
  $('#menu').hidden = true;
  setOverlay('#end', false);
  setOverlay('#pause', false);
  $('#hud').hidden = true;
  setOverlay('#lobby', true);
  netMsg('');
  renderRoom();
  if (!net?.room)
    ($('#netName') as HTMLInputElement).value
      ? $<HTMLInputElement>('#netCode').focus()
      : $<HTMLInputElement>('#netName').focus();
}

function connect(): NetClient {
  const url = relayUrl();
  if (net && !net.closed && net.url === url) return net;
  net?.close();
  closePadLinks();
  const c = new NetClient(url);
  net = c;
  seatName = '';
  netMsg(t('net.connecting'));
  c.onRoom = (r) => {
    if (net !== c) return;
    if (r.sim !== simBuild()) {
      netMsg(t('net.versionMismatch', { room: r.sim ?? 'old', page: simBuild() }));
      if (rejoin) {
        const why = $('#netMsg').textContent ?? '';
        connectionLost(why);
      }
      return;
    }
    if (!rematchWanted) netMsg('');
    if (rejoin) {
      // back in the room after a dropped socket. Usually the relay kept this screen's seats (it resumed with its key);
      // if it gave up on it first, its seats went to bots: take back the ones that are still free
      for (const seat of rejoin.seats.splice(0))
        if (r.slots[seat.slot] && !r.slots[seat.slot].owner) c.claim(seat.slot, seat.name);
      if (!r.playing) {
        // no match to catch up with: the room view
        rejoin = null;
        clearTimeout(rejoinTimer);
        banner('');
        setOverlay('#pause', false);
        setOverlay('#end', false);
        paused = false;
        startAttract(r.map);
        openLobby();
        netMsg(t('net.reconnected'));
      } // else the 'start' that follows this message ends the rejoin
    }
    syncRoomRules(c, r);
    if (r.host) store.set('roomCode', r.code); // host again later (or after the relay restarts) and the room gets this code back
    if (isOnline() && !session().ended) {
      roomPlayers(r);
      if (!$('#lobby').hidden) renderRoom();
    } else renderRoom();
    if (isOnline()) ren.cosmetics = hats(match!.header.slots.length); // a phone picked a hat, or someone took over a slot
    tryRematch();
  };
  c.onStart = (s, _mine, late) => {
    if (net !== c) return;
    rejoined = !!rejoin;
    rejoin = null;
    clearTimeout(rejoinTimer);
    resetMatchFlags();
    rematchWanted = false;
    catching = false;
    desyncSeen = false;
    $('#menu').hidden = true;
    setOverlay('#end', false);
    setOverlay('#pause', false);
    // a screen joining mid-match stays in the room view (the match catches up behind it) so its players can take over a
    // bot; one that was already in the match and dropped goes straight back to it
    const lobby = late && !rejoined;
    setOverlay('#lobby', lobby);
    $('#hud').hidden = lobby;
    padHeld.clear();
    padTap.clear();
    padSent.clear();
    padBuzz.clear();
    padHeard.clear();
    roomPlayers(c.room!);
    begin(s, late ? 0 : COUNTDOWN);
    if (lobby) {
      netMsg('');
      renderRoom();
    }
    ren.labels = c.room!.slots.map((sl) => sl.owner ?? null);
  };
  c.onPad = (slot, b, n) => {
    if (net === c) padIn(slot, b, n);
  };
  // a phone offers a direct link; answer it (a new offer from the same phone replaces its old link)
  c.onSig = (from, raw) => {
    if (net !== c || !p2pSupported()) return;
    const d = raw as Sig;
    let l = padLinks.get(from);
    if (d && typeof d === 'object' && 'sdp' in d && d.sdp?.type === 'offer' && d.g !== l?.gen) {
      l?.close();
      const nl = new PadLink(false, c.room?.ice, d.g, (x) => c.sig(x, from));
      nl.onMessage = (m) => {
        if (padLinks.get(from) === nl && m.t === 'p') {
          const s = slotOfPid(from);
          if (s >= 0) padIn(s, m.b, m.n);
        }
      };
      nl.onClose = () => {
        if (padLinks.get(from) === nl) padLinks.delete(from);
      };
      nl.onOpen = () => {
        const s = slotOfPid(from);
        if (s >= 0) padSent.delete(s);
      }; // resend the phone's view over the link
      padLinks.set(from, (l = nl));
    }
    l?.receive(d);
  };
  // the relay said no. While rejoining that is final (the room closed while this screen was away)
  c.onError = (message, code) => {
    if (net !== c) return;
    // the relay names what went wrong; its own English sentence is the fallback for a code this page does not know
    const msg = code ? t(`err.${code}`) : message;
    if (rejoin) {
      connectionLost(msg);
      return;
    }
    netMsg(msg);
    if (isOnline()) toast(msg);
  };
  // the socket dropped or never opened: a screen that was in a room tries to get back in; otherwise say so
  c.onClose = () => {
    if (net !== c) return;
    if (c.room || rejoin) lostRoom(c);
    else netMsg(import.meta.env.DEV ? t('net.unreachableDev', { url: relayUrl() }) : t('net.unreachable'));
  };
  c.onDrop = (slot, name) => {
    if (isOnline()) toast(t('toast.left', { name }), match!.s.players[slot]?.team ?? -1);
  };
  c.onHand = (slot, human, _mine, name) => {
    if (!human || !name || !isOnline()) return;
    const team = match!.s.players[slot].team;
    const who = t('who.role', { team: teamName(team), role: roleName(match!.header.slots[slot].role) });
    toast(t('toast.takesOver', { name, who }), team);
  };
  c.onDesync = (tick) => {
    desyncSeen = true;
    toast(t('toast.desync', { tick: String(tick) }));
    tryRematch();
  };
  c.onReport = (tick, slot, kind) => {
    if (kind === 'report' && phoneSlots.has(slot))
      toast(t('toast.phoneReport', { name: ren.labels[slot] ?? t('who.phonePlayer'), time: fmtTime(tick) }));
  };
  c.onSaved = (what) => {
    if (what === 'report') toast(t('toast.reportSaved'));
  };
  return c;
}

/**
 * The room's socket dropped. The relay keeps this screen's seat for SCREEN_GRACE_MS, so this joins the same room again
 * with the screen's key, retried with backoff for REJOIN_MS, then given up. Its players' and phones' slots are still
 * its own, and a match that is still on comes back as a late join (the screen replays it to catch up) that takes its
 * slots back from a handover tick. Should the relay have given up on it already, the seats its own players held are
 * claimed again if no one took them.
 */
function lostRoom(c: NetClient) {
  const r = c.room;
  if (!rejoin) {
    if (!r) return;
    rejoin = {
      code: r.code,
      tries: 0,
      since: performance.now(),
      seats: r.slots.flatMap((sl, i) =>
        sl.mine && !sl.phone && sl.owner ? [{ slot: i, name: sl.owner }] : [],
      ),
    };
    closePadLinks();
    setOverlay('#pause', false);
    paused = false;
    if (!$('#report').hidden) closeReport();
    if (!attract && $('#lobby').hidden && !endShown) banner(t('banner.reconnecting'));
    else netMsg(t('net.lostReconnecting'));
  }
  const rj = rejoin;
  if (performance.now() - rj.since > REJOIN_MS) {
    connectionLost(t('net.lost'));
    return;
  }
  clearTimeout(rejoinTimer);
  rejoinTimer = window.setTimeout(
    () => {
      if (rejoin !== rj) return;
      const n = connect();
      n.join(rj.code, savedStr('name') || t('room.defaultName'), 'display', undefined, screenKey, PLAYER_ID);
      n.hat(resolveHat(options.hat));
      if (!$('#lobby').hidden) netMsg(t('net.lostReconnecting'));
    },
    Math.min(4000, 400 * 2 ** rj.tries++),
  );
}
/** could not get back in: no dead match left running, no room state left behind, and the way back in on screen */
function connectionLost(msg: string) {
  leaveRoom();
  banner('');
  setOverlay('#pause', false);
  setOverlay('#end', false);
  paused = false;
  if (!$('#report').hidden) closeReport();
  startAttract();
  openLobby();
  netMsg(t('net.hostAgain', { reason: msg }));
}

/** Rematch: start once the relay has closed the last match (it does so when every input up to the win is in) */
function tryRematch() {
  const r = net?.room;
  if (!rematchWanted || !r || (r.playing && !desyncSeen)) return;
  rematchWanted = false;
  if (r.slots.some((x) => x.owner)) net!.start();
  else netMsg(t('net.takeSlot'));
}

/** this screen's players: keyboard and gamepad players get devices, phone players get their phone's buttons */
function roomPlayers(r: RoomMsg) {
  const here = r.slots
    .map((sl, i) => ({ sl, i }))
    .filter(({ sl }) => sl.owner && sl.display === r.me.display);
  const keys = here.filter(({ sl }) => !sl.phone);
  const next = new Set(here.filter(({ sl }) => sl.phone).map(({ i }) => i));
  for (const s of phoneSlots)
    if (!next.has(s)) {
      padHeld.delete(s);
      padTap.delete(s);
      padSent.delete(s);
      padHeard.delete(s);
    }
  phoneSlots = next;
  locals = keys.map(({ i }, k) => ({ slot: i, devs: devicesFor(k, keys.length) }));
  ren.locals = locals.map((l) => l.slot);
  // the screen sees as one team only when everyone playing on it (keyboard, gamepad or phone) is on that team:
  // a phone on the other team needs its own pings, and its own side of the dark, shown here too
  const teamsHere = new Set(here.map(({ sl }) => sl.team));
  viewerTeam = teamsHere.size === 1 ? [...teamsHere][0] : -1;
  if (isOnline()) ren.labels = r.slots.map((sl) => sl.owner ?? null);
}
/** one player on a screen gets every device; two split the keyboard (and the first two gamepads); more get a gamepad each */
function devicesFor(k: number, n: number): Device[] {
  if (n === 1) return ['kbAny', 'pad0', 'touch'];
  return k === 0 ? ['kb1', 'pad0'] : k === 1 ? ['kb2', 'pad1'] : [`pad${k}` as Device];
}
/** what player `k` of `n` on this screen plays with, in words */
function deviceName(k: number, n: number): string {
  if (n === 1) return t('device.any');
  if (k === 0) return t('device.wasd');
  if (k === 1) return t('device.arrows');
  return t('device.pad', { n: k + 1 });
}

function renderRoom() {
  const r = net?.room;
  $('#lobbyJoin').hidden = !!r;
  $('#lobbyRoom').hidden = !r;
  if (!r) return;
  $('#roomCode').textContent = r.code;
  // phones scan this screen's own code, so they play on this screen
  const url = padLink(r.code, r.me.display, r.lan);
  const qr = $('#roomQr');
  if (qr.dataset.url !== url) {
    qr.innerHTML = renderSVG(url, { border: 1 });
    qr.dataset.url = url;
    qr.querySelector('svg')?.setAttribute('class', 'size-full');
  }
  $('#roomQrUrl').textContent = url.replace(/^https?:\/\//, '');
  const screen = (id?: number) => {
    const d = r.displays.find((x) => x.id === id);
    return d ? (d.me ? t('room.thisScreen') : d.label) : '';
  };
  const col = (team: number) =>
    r.slots
      .map((sl, i) => ({ sl, i }))
      .filter(({ sl }) => sl.team === team)
      .map(
        ({ sl, i }) =>
          `<button type="button" data-slot="${i}" class="flex min-h-12 items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left text-sm cursor-pointer ${sl.mine ? 'border-seed bg-seed/15 text-ink' : sl.owner ? 'border-white/15 bg-deep text-ink cursor-default' : 'border-dashed border-white/20 bg-transparent text-mute hover:bg-white/5'}" ${sl.owner && !sl.mine ? 'disabled' : ''}>
      <span class="shrink-0 font-bold" style="color:${COLORS[team]}">${esc(roleName(sl.role))}</span>
      <span class="min-w-0 text-right">${sl.owner ? `<span class="block truncate">${esc(sl.owner)}</span><span class="block truncate text-xs text-mute">${sl.phone ? '📱 ' : ''}${esc(screen(sl.display))}</span>` : esc(t('room.botSlot'))}</span></button>`,
      )
      .join('');
  $('#slots').innerHTML =
    `<div class="flex flex-col gap-2"><b class="font-display text-dusk">${esc(teamName(0))}</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">${esc(teamName(1))}</b>${col(1)}</div>`;
  // players on this screen
  const mine = r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.mine && !sl.phone);
  const you = savedStr('name') || t('room.defaultName');
  if (!seatName) seatName = you;
  const moving = mine.some(({ sl }) => sl.owner === seatName);
  const players = tList(
    mine.map(({ sl }, k) =>
      t('room.hint.player', { name: sl.owner ?? '', device: deviceName(k, mine.length) }),
    ),
  );
  const hintKey = r.playing
    ? 'room.hint.playing'
    : !mine.length
      ? 'room.hint.empty'
      : moving
        ? 'room.hint.move'
        : 'room.hint.seat';
  $('#seatHint').textContent = t(hintKey, { name: seatName, players });
  $('[data-act=watchOnly]').hidden = !mine.length;
  const screens = tList(r.displays.map((d) => (d.me ? t('room.screenMe', { label: d.label }) : d.label)));
  $('#roomScreens').textContent = t('room.screens', {
    screens,
    phones: r.players.length ? tList(r.players) : t('room.noPhones'),
  });
  // map, size and positions change between matches; mid-match only taking over a bot (or giving a slot back) does
  const live = r.playing;
  const watching = isOnline() && !session().ended; // this screen runs the match that is on
  document.querySelectorAll<HTMLButtonElement>('[data-net=roomSize] button').forEach((b) => {
    b.disabled = live;
    b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-net=roomMap] button').forEach((b) => {
    b.disabled = live;
    b.setAttribute('aria-pressed', String(b.dataset.v === r.map));
  });
  document.querySelectorAll<HTMLButtonElement>('#arrangeRow button').forEach((b) => {
    b.disabled = live || r.slots.filter((x) => x.owner).length === 0;
  });
  if (!watching) previewMap(r.map);
  const start = $<HTMLButtonElement>('#netStart');
  if (live) {
    start.disabled = !watching;
    start.textContent = t(watching ? 'lobby.start.back' : 'lobby.start.joining');
    start.dataset.act = 'resumeMatch';
  } else {
    start.disabled = !r.slots.some((s) => s.owner);
    start.textContent = t(start.disabled ? 'lobby.start.needSlot' : 'lobby.start');
    start.dataset.act = 'netStart';
  }
  if (['localhost', '127.0.0.1'].includes(location.hostname) && !r.lan) netMsg(t('net.noLan'));
}
// HTML built as strings (slot lists, awards, HUD) escapes player-typed text here; everything else uses textContent
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** held buttons plus anything tapped since the last tick, so a quick tap is never lost */
function padMask(slot: number): number {
  const heard = padHeard.get(slot);
  if (heard !== undefined && performance.now() - heard > PAD_SILENT_MS) padHeld.set(slot, 0); // gone quiet: let go
  const b = (padHeld.get(slot) ?? 0) | (padTap.get(slot) ?? 0);
  padTap.set(slot, 0);
  return b;
}

/** tell each phone on this screen what its firefly is doing, and buzz it on the moments that matter */
function padFeedback(ev: Ev[]) {
  const s = match!.s;
  const buzz = (slot: number, ms: number) => {
    if (phoneSlots.has(slot)) padBuzz.set(slot, Math.max(padBuzz.get(slot) ?? 0, ms));
  };
  for (const e of ev) {
    if (e.e === 'kill') {
      buzz(e.victim as number, 300);
      buzz(e.by as number, 60);
    } else if (e.e === 'deposit' || e.e === 'transform' || e.e === 'beetle_mount') buzz(e.slot as number, 50);
    else if (e.e === 'kiln_claimed') buzz(e.slot as number, 40);
    else if (e.e === 'seed_picked' || e.e === 'spawn') buzz(e.slot as number, 20);
    else if (e.e === 'win')
      for (const i of phoneSlots)
        buzz(i, s.players[i].team === TEAM.indexOf(e.team as 'dusk' | 'dawn') ? 400 : 150);
    else if (e.e === 'ping') {
      buzz(e.slot as number, e.busy ? 120 : 40);
      if (e.busy) padBusy.set(e.slot as number, s.tick + 120);
    }
    // the attacks that really happened (the phone itself only buzzes once per press)
    else if (e.e === 'dive' || e.e === 'strike' || e.e === 'shot') buzz(e.slot as number, 15);
    else if (e.e === 'clash') {
      buzz(e.a as number, 70);
      buzz(e.b as number, 70);
    } else if (e.e === 'block') buzz(e.slot as number, 40);
    else if (e.e === 'tug') {
      buzz(e.slot as number, 60);
      buzz(e.rider as number, 120);
    } else if (e.e === 'deposit_start') buzz(e.slot as number, 15);
    else if (e.e === 'wick_lost')
      for (const i of phoneSlots) if (TEAM[s.players[i].team] === e.team) buzz(i, 120);
  }
  for (const i of phoneSlots) {
    const p = s.players[i];
    const call = (padBusy.get(i) ?? 0) > s.tick ? 'busy' : p.ping > 0 ? 'coming' : undefined;
    const bk = beetleAction(s, match!.w, p, 100 * 256);
    const d: PadView = {
      team: p.team,
      form: p.form,
      alive: p.alive,
      carrying: !!p.carrying,
      riding: !!p.riding,
      ...(call ? { call } : {}),
      ...(bk ? { beetle: bk } : {}),
      ...(session().ended ? { won: s.winner as Team } : {}),
    };
    const key = JSON.stringify(d),
      b = padBuzz.get(i),
      note = padNote.get(i);
    if (key === padSent.get(i) && !b && !note) continue;
    padSent.set(i, key);
    padBuzz.delete(i);
    padNote.delete(i);
    const pid = net!.room?.slots[i]?.pid;
    const l = pid === undefined ? undefined : padLinks.get(pid);
    if (!(l?.healthy && l.send({ t: 'fb', d, buzz: b, ...(note ? { note } : {}) }))) net!.fb(i, d, b, note);
  }
}

// ------------------------------------------------------------------ agent hooks (AGENTS.md §5)
Object.assign(window, {
  lanternfall: {
    get match() {
      return match;
    },
    ascii: () => match && observeAscii(match.s, match.w),
    hash: () => match && hashState(match.s),
    log: () => match?.ndjson(),
    get net() {
      return net;
    },
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    step: (n = 1) => {
      for (let i = 0; i < n; i++) tick();
      ren.draw(match!.s, 1, viewerTeam);
      return match!.s.tick;
    },
    savedLogs: () => store.get<string[]>('logs', []),
  },
});

// dev only: the hook tools/video/record.ts films matches through. Never in a production build.
if (import.meta.env.DEV)
  (window as unknown as { __film: unknown }).__film = {
    /** a bot match on `map`, HUD on, no menus, no countdown; the page stops running it in real time */
    start(o: { seed: number; map: string; size: number; tier: Tier }) {
      filming = true;
      settings.mode = 'watch';
      resetMatchFlags();
      locals = [];
      viewerTeam = -1;
      ren.labels = [];
      for (const id of ['#menu', '#end', '#pause', '#lobby', '#loading']) setOverlay(id, false);
      $('#hud').hidden = false;
      hudKey = '';
      begin(Match.create(o.seed, lineup(o.seed, o.size, [], [o.tier, o.tier]), 'web', o.map), 0);
      const m = match as Match;
      return {
        players: m.s.players.map((p) => ({ slot: p.slot, team: p.team, role: p.role })),
        map: m.w.map.id,
        tun: m.w.tun,
      };
    },
    /** advance `n` ticks; returns their events and where everyone is (world px) */
    step(n: number) {
      filmEv = [];
      for (let i = 0; i < n; i++) tick();
      const s = match!.s;
      return {
        ev: filmEv,
        tick: s.tick,
        winner: s.winner,
        winBy: s.winBy,
        hearth: s.hearth,
        wicks: s.wicks,
        beetle: Math.round(s.beetle.x / 256),
        players: s.players.map((p) => ({
          x: Math.round(p.x / 256),
          y: Math.round(p.y / 256),
          form: p.form,
          alive: p.alive,
          carrying: p.carrying,
          riding: p.riding,
        })),
        stones: s.stones.map((x) => ({ x: Math.round(x.x / 256), y: Math.round(x.y / 256), owner: x.owner })),
        kilns: s.kilns.map((x) => ({
          x: Math.round(x.x / 256),
          y: Math.round(x.y / 256),
          type: x.type,
          owner: x.owner,
        })),
      };
    },
    /** draw the current tick; `cam` zooms the playfield onto world point (x, y) */
    draw(cam?: { x: number; y: number; zoom: number }) {
      const st = ren.app.stage,
        z = cam?.zoom ?? 1;
      st.scale.set(z);
      st.position.set(cam ? 960 - cam.x * z : 0, cam ? 540 - cam.y * z : 0);
      ren.draw(match!.s, 1, viewerTeam);
      hud();
    },
  };

boot().catch((e) => {
  $('#loadMsg').textContent = t('load.failed', { error: e instanceof Error ? e.message : String(e) });
  console.error(e);
});
