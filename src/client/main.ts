/// <reference types="vite/client" />
// Browser client: menus, fixed-timestep loop, local devices, HUD. The sim and bots are the same code the CLI runs.
import './style.css';
import { Renderer, Asset } from './render';
import { Input, Device, mountTouch } from './input';
import { Sfx } from './audio';
import { Match, lineup, SlotSpec, simBuild } from '../net/match';
import { RollbackSession } from '../net/rollback';
import { NetClient, uploadLog, RoomMsg } from '../net/online';
import { PadLink, PadInbox, p2pSupported, type Sig } from '../net/p2p';
/** a phone that has sent nothing for this long (it resends every 100 ms over its link, every 500 ms through the relay) is let go of: no stuck buttons */
const PAD_SILENT_MS = 1500;
import { B, TEAM, Ev, progress, hashState, Team, wicksFor, beetleAction } from '../sim/sim';
import { observeAscii } from '../sim/observe';
import { renderSVG } from 'uqr';
import type { PadView } from '../net/protocol';
import { isHandheld } from './device';
import type { Tier } from '../ai/bot';
import { MAPS, DEFAULT_MAP, compileTuning } from '../sim/world';
import tuningJson from '../../data/tuning.json';
import { BUILD_LABEL, GIT_COMMIT } from '../version';

const BASE = import.meta.env.BASE_URL;
for (const el of document.querySelectorAll<HTMLElement>('.build-label')) { el.textContent = `v${BUILD_LABEL}`; el.title = `commit ${GIT_COMMIT}`; }
const TOUCH = matchMedia('(pointer: coarse)').matches;
/** on-screen buttons only while a human is playing, never over menus */
const syncTouch = () => { $('#touch').hidden = !(TOUCH && !attract && settings.mode !== 'watch' && $('#menu').hidden && $('#pause').hidden && $('#end').hidden && $('#lobby').hidden); };
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const TICK_MS = 1000 / 60;
const COUNTDOWN = 180;

type Mode = 'solo' | 'couch' | 'room' | 'watch';
interface Settings { mode: Mode; team: Team; role: 'glimmer' | 'matriarch'; size: number; tier: Tier; map: string; share: boolean }
const MAP_IDS = Object.keys(MAPS);
/** the chosen map, or a seeded pick when the menu says Random */
const mapFor = (choice: string, seed: number) => MAPS[choice] ? choice : MAP_IDS[seed % MAP_IDS.length];
/** a local match and an online rollback session look the same to the client */
type Game = Match | RollbackSession;
interface Local { slot: number; devs: Device[] }

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('lanternfall.' + k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('lanternfall.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const settings: Settings = { mode: 'solo', team: 0, role: 'glimmer', size: 4, tier: 'silver', map: DEFAULT_MAP, share: false, ...store.get<Partial<Settings>>('settings', {}) };
if ((settings.mode as string) === 'online' || (settings.mode as string) === 'party') settings.mode = 'room'; // older saves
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
const DEFAULT_RELAY = (import.meta.env.VITE_RELAY_URL as string | undefined) ?? (() => {
  const ws = location.protocol === 'https:' ? 'wss' : 'ws';
  return import.meta.env.DEV || !location.host ? `${ws}://${location.hostname || 'localhost'}:8787/ws` : `${ws}://${location.host}/ws`;
})();
const relayUrl = () => store.get<string>('relay', '') || DEFAULT_RELAY;
const httpBase = () => relayUrl().replace(/^ws/, 'http').replace(/\/ws\/?$/, '');
let locals: Local[] = [];
/** slots on this screen played from phones: their buttons arrive through the relay */
let phoneSlots = new Set<number>();
const padHeld = new Map<number, number>(), padTap = new Map<number, number>();
const padSent = new Map<number, string>(), padBuzz = new Map<number, number>();
/** slot -> tick until which its phone shows 'Matriarch busy' after a ping she couldn't answer */
const padBusy = new Map<number, number>();
/** direct WebRTC links from phones attached to this screen, by the phone's relay id (src/net/p2p.ts); the relay is the fallback */
const padLinks = new Map<number, PadLink>();
let padInbox = new PadInbox();
const slotOfPid = (pid: number) => net?.room?.slots.findIndex((sl) => sl.pid === pid && sl.display === net!.room!.me.display) ?? -1;
const padHeard = new Map<number, number>(); // slot -> when its phone last sent anything
function closePadLinks() { for (const l of padLinks.values()) l.close(); padLinks.clear(); padInbox = new PadInbox(); padHeard.clear(); }
/** a phone's buttons, from the relay or its link: keep the newest, and OR in taps between ticks */
function padIn(slot: number, b: number, n?: number) {
  padHeard.set(slot, performance.now()); // a repeat still says the phone is there
  if (!padInbox.accept(net?.room?.slots[slot]?.pid, n)) return;
  padHeld.set(slot, b); padTap.set(slot, (padTap.get(slot) ?? 0) | b);
}
let attract = true;
let paused = false;
let countdown = 0;
let speed = 1;
let acc = 0, last = performance.now();
let endShown = false;
let viewerTeam = -1;
let audioReady = false;
let sfxIds: string[] = [];
/** dev only: tools/video drives the match one frame at a time (window.__film), so the wall clock and its timers stay out of it */
let filming = false;
let filmEv: Ev[] = [];

// ------------------------------------------------------------------ boot
async function boot() {
  const manifest = await (await fetch(BASE + 'manifest.json')).json() as { assets: Asset[] };
  sfxIds = manifest.assets.filter((a) => a.kind === 'wav').map((a) => a.id.replace('audio.sfx.', ''));
  await ren.init($('#stageHost'), manifest.assets, BASE, (f) => { $('#loadBar').style.width = `${Math.round(f * 100)}%`; });
  $('#loading').hidden = true;
  bindMenu();
  startAttract();
  showMenu();
  if (new URLSearchParams(location.search).get('room')) openLobby(); // invite link
  if (TOUCH) mountTouch($('#touch'), input);
  requestAnimationFrame(frame);
}

function ensureAudio() {
  if (audioReady) { sfx.resume(); return; }
  audioReady = true;
  void sfx.init(BASE, sfxIds);
}

// ------------------------------------------------------------------ menus
function bindMenu() {
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return;
      const v = b.dataset.v!;
      (settings as unknown as Record<string, unknown>)[k] = k === 'size' || k === 'team' ? Number(v) : v;
      store.set('settings', settings); syncMenu();
      if (k === 'map' && MAPS[v as string]) previewMap(v as string);
    });
  });
  $('#play').addEventListener('click', play);
  const share = $<HTMLInputElement>('#share');
  share.checked = settings.share;
  share.addEventListener('change', () => { settings.share = share.checked; store.set('settings', settings); });
  bindLobby();
  // the name rooms show over your firefly: editable from the main menu as well as the room's join form, one stored value
  const menuName = $<HTMLInputElement>('#menuName'), roomName = $<HTMLInputElement>('#netName');
  menuName.value = store.get('name', '');
  menuName.addEventListener('input', () => {
    const was = store.get('name', ''), v = menuName.value.trim().slice(0, 16);
    store.set('name', v); roomName.value = v;
    if (seatName === was) seatName = v; // already in a room: the next slot you take goes by the new name
  });
  roomName.addEventListener('input', () => { menuName.value = roomName.value; });
  document.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act!, b)));
  input.onKey = (code) => {
    if (code === 'Escape' && !$('#report').hidden) { closeReport(); return; }
    if (code === 'Escape' && !$('#lobby').hidden && isOnline() && !session().ended) { act('resumeMatch'); return; }
    if (code === 'Escape' && match && !attract) { if (endShown) return; paused ? act('resume') : pause(); }
    if (code === 'F1') { ren.debug = !ren.debug; $('#debug').hidden = !ren.debug; }
    if (code === 'F8' && match && !attract && locals[0]) openReport();
    if (settings.mode === 'watch' && !attract && ['Digit1', 'Digit2', 'Digit3'].includes(code)) { speed = [1, 2, 4][Number(code.slice(5)) - 1]; toast(`Speed ×${speed}`); }
    if ((code === 'Enter' || code === 'Space') && !$('#menu').hidden && document.activeElement === document.body) play();
  };
  syncMenu();
}

function play() { ensureAudio(); settings.mode === 'room' ? openLobby() : startMatch(); }

function syncMenu() {
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(String(settings[k]) === b.dataset.v)));
  });
  const watch = settings.mode === 'watch';
  // every row stays in place in every mode (no layout shift); rows a mode doesn't use are disabled, not hidden
  const off: Record<string, boolean> = {
    team: watch || settings.mode === 'room',  // a room picks slots in its lobby
    role: watch || settings.mode === 'room',
    size: settings.mode === 'room',
    tier: settings.mode === 'room',           // room bots are always silver
    map: settings.mode === 'room',            // rooms pick their map in the lobby
  };
  for (const k of Object.keys(off)) {
    const seg = $(`.seg[data-k=${k}]`);
    seg.querySelectorAll('button').forEach((b) => { b.disabled = off[k]; });
    seg.previousElementSibling?.classList.toggle('opacity-45', off[k]);
  }
  $('#play').textContent = watch ? 'Watch' : settings.mode === 'couch' ? 'Play couch match' : settings.mode === 'room' ? 'Host or join a room' : 'Play';
  onlineUi(settings.mode === 'room');
}

/** show [data-online] and hide [data-offline] elements, or the reverse */
function onlineUi(on: boolean) {
  document.querySelectorAll<HTMLElement>('[data-offline]').forEach((el) => { el.hidden = on; });
  document.querySelectorAll<HTMLElement>('[data-online]').forEach((el) => { el.hidden = !on; });
}

function showMenu() { $('#menu').hidden = false; $('#pause').hidden = true; $('#end').hidden = true; $('#hud').hidden = true; $('#lobby').hidden = true; syncMenu(); }

function act(a: string, btn?: HTMLButtonElement) {
  if (a === 'resume') { paused = false; $('#pause').hidden = true; last = performance.now(); }
  if (a === 'restart') {
    $('#pause').hidden = true; $('#end').hidden = true;
    if (net && match === net.session) { // same room, same slots, same map: anyone can start it
      paused = false; rematchWanted = true; startAttract(net.room?.map); openLobby(); netMsg('Starting the rematch…'); tryRematch();
    }
    else startMatch();
  }
  if (a === 'roomOpen' && net) {
    $('#pause').hidden = true; $('#end').hidden = true; paused = false;
    if (isOnline() && session().ended) startAttract(net.room?.map); // the match is over: preview the room's map behind the lobby
    openLobby();
  }
  if (a === 'resumeMatch') { $('#lobby').hidden = true; $('#hud').hidden = false; last = performance.now(); }
  if (a === 'swapTeams') net?.arrange('swap');
  if (a === 'shuffle') net?.arrange('shuffle');
  if (a === 'menu') { $('#pause').hidden = true; $('#end').hidden = true; paused = false; net?.close(); net = null; startAttract(); showMenu(); }
  if (a === 'report') openReport();
  if (a === 'reportCancel') closeReport();
  if (a === 'host') { const n = netName(); if (n) connect().create(n, netSize, store.get('roomCode', '')); } // the relay keeps the last code if it is free
  if (a === 'join') {
    const n = netName(); const code = $<HTMLInputElement>('#netCode').value.trim().toUpperCase();
    if (!n) return; if (code.length !== 4) { netMsg('Room codes are 4 letters.'); return; }
    // a phone joins as a controller unless asked to be a screen of its own
    if (HANDHELD && !$<HTMLInputElement>('#netAsScreen').checked) { location.href = padLink(code); return; }
    connect().join(code, n);
  }
  if (a === 'addPlayer') { const r = net?.room; seatName = `Player ${(r ? r.slots.filter((x) => x.mine && !x.phone).length : 0) + 1}`; renderRoom(); }
  if (a === 'watchOnly' && net?.room) { net.room.slots.forEach((x, i) => { if (x.mine) net!.claim(i); }); }
  if (a === 'netStart') net?.start();
  if (a === 'invite' && net?.room) {
    const link = `${location.origin}${location.pathname}?room=${net.room.code}`; // a computer joins as a screen, a phone as a controller
    navigator.clipboard.writeText(link).then(() => { if (btn) btn.textContent = 'Link copied'; }, () => netMsg(`Share this link: ${link}`));
  }
  if (a === 'lobbyBack') { net?.close(); net = null; showMenu(); }
  if (a === 'copy' && match) {
    navigator.clipboard.writeText(match.ndjson()).then(() => { if (btn) btn.textContent = 'Copied'; }, () => { if (btn) btn.textContent = 'Copy blocked here'; });
  }
  if (a === 'download' && match) {
    const url = URL.createObjectURL(new Blob([match.ndjson()], { type: 'application/x-ndjson' }));
    const l = document.createElement('a'); l.href = url; l.download = `lanternfall-${match.header.seed}-t${match.s.tick}.ndjson`; l.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

function pause() { paused = true; $('#pause').hidden = false; resetButtons(); }
function resetButtons() { document.querySelectorAll<HTMLButtonElement>('[data-act=copy]').forEach((b) => (b.textContent = 'Copy match log')); }

// ------------------------------------------------------------------ matches
function newSeed() { return (Date.now() ^ (Math.random() * 1e9)) >>> 0; }

/** the bot match behind the menus: on the map the menu (or the room) has picked, so you can see it before playing */
function startAttract(map?: string) {
  attract = true; locals = []; ren.labels = []; viewerTeam = -1; speed = 1;
  const seed = newSeed();
  const id = map && MAPS[map] ? map : MAPS[settings.map] ? settings.map : mapFor('random', seed);
  begin(Match.create(seed, lineup(seed, 5, [], ['silver', 'silver']), 'web', id), 0);
}
/** switch the background preview to `map` if the menus are showing another one */
function previewMap(map: string) { if (attract && MAPS[map] && match?.header.map !== map) startAttract(map); }

function startMatch() {
  ren.labels = [];
  attract = false; endShown = false; paused = false; speed = 1;
  $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true; $('#hud').hidden = false;
  const seed = newSeed();
  const humans: { team: Team; role: 'matriarch' | 'glimmer'; device: string }[] = [];
  if (settings.mode === 'solo') humans.push({ team: settings.team, role: settings.role, device: 'kbAny|pad0|touch' });
  if (settings.mode === 'couch') {
    humans.push({ team: settings.team, role: settings.role, device: 'kb1|pad0' });
    humans.push({ team: (1 - settings.team) as Team, role: settings.role, device: 'kb2|pad1' });
  }
  const slots: SlotSpec[] = lineup(seed, settings.size, humans, [settings.tier, settings.tier]);
  locals = slots.map((s, slot) => ({ s, slot })).filter(({ s }) => s.kind === 'human').map(({ s, slot }) => ({ slot, devs: (s.device ?? 'kbAny').split('|') as Device[] }));
  viewerTeam = settings.mode === 'solo' ? settings.team : -1;
  begin(Match.create(seed, slots, 'web', mapFor(settings.map, seed)), COUNTDOWN);
  store.set('lastSeed', seed);
}

function begin(m: Game, cd: number) {
  match = m; countdown = cd; acc = 0; last = performance.now(); endPending = false;
  onlineUi(isOnline());
  ren.setup(m.w, m.s);
  ren.locals = locals.map((l) => l.slot);
  $('#toasts').innerHTML = '';
  tipsShown.clear();
  const myRole = locals[0] ? m.header.slots[locals[0].slot].role : settings.role;
  if (!attract && locals.length) tip('role', myRole === 'matriarch'
    ? `You are the Matriarch: hold up or flap to fly, let go to float, Down to drop; action dives (push the attack stick, or hold a direction, to aim it). Touch kilns to claim them for your Glimmers. Lose ${wicksFor(m.w, m.s.players, m.s.players[locals[0].slot].team)} wicks and your team loses.`
    : 'You are a Glimmer: grab seeds from pods, deposit at your hearth, ride the beetle to your gate, or stand on moonstones to light them.');
  banner('');
}

// ------------------------------------------------------------------ loop
function frame(now: number) {
  requestAnimationFrame(frame);
  if (!match || filming) return;
  acc += Math.min(now - last, 250); last = now;
  // an online match never stops for a menu: the other players are still playing
  const hold = paused && !isOnline();
  let steps = hold ? 0 : Math.floor(acc / TICK_MS);
  acc -= steps * TICK_MS;
  if (hold) acc = 0;
  if (steps && isOnline() && session().catchUp()) steps++;
  for (let i = 0; i < steps * (attract ? 1 : speed); i++) tick();
  // joined mid-match: replay the match so far as fast as this device allows, ~30 ms a frame
  if (isOnline() && countdown === 0 && session().behind() > 30) {
    if (!catching) { catching = true; banner('Catching up…'); }
    const t0 = performance.now();
    while (session().behind() > 0 && performance.now() - t0 < 30) tick();
  } else if (catching && isOnline() && session().behind() === 0) {
    catching = false; banner('');
    if ($('#lobby').hidden) toast('Caught up. Pause, then Room: change slot to take over a bot.');
    else netMsg('Caught up with the match. Tap a bot to take it over, or Back to match to watch.');
  }
  ren.draw(match.s, paused ? 1 : acc / TICK_MS, viewerTeam);
  hud();
  syncTouch();
}

function tick() {
  const m = match!;
  // pause from gamepad start
  for (const l of locals) if (input.read(l.devs.filter((d) => d.startsWith('pad'))) & B.START && !paused && !endShown && !attract) { pause(); return; }
  if (countdown > 0) {
    if (countdown % 60 === 0) { banner(String(countdown / 60)); sfx.play('countdown_tick'); }
    if (--countdown === 0) { banner('Go!', 600); sfx.play('countdown_go'); }
    return;
  }
  const online = isOnline();
  if (!online && m.s.winner >= 0) {
    if (attract && m.s.tick > m.s.endTick + 300) startAttract();
    return;
  }
  ren.capture(m.s);
  const typing = !$('#report').hidden;
  const masks = new Map(locals.map((l) => [l.slot, paused || typing ? 0 : input.read(l.devs)]));
  input.endTick();
  const ev = m.tick((slot) => masks.get(slot) ?? (phoneSlots.has(slot) ? padMask(slot) : 0));
  if (filming) filmEv.push(...ev);
  if (!catching) ren.events(ev, m.s);
  if (online && phoneSlots.size) padFeedback(ev);
  if (!attract && !catching) {
    sfx.events(ev, new Set(locals.map((l) => l.slot)), viewerTeam < 0 ? null : m.s.winner === viewerTeam);
    narrate(ev);
    tipsForTick();
  }
  // online, a win only counts once every player's inputs up to it have arrived (no rollback can undo it)
  const over = online ? session().ended : m.s.winner >= 0;
  if (over && !attract && !endPending && !filming) {
    endPending = true;
    saveLog(m);
    shareLog(m);
    setTimeout(showEnd, 1600);
  }
}

// ------------------------------------------------------------------ HUD & messages
const ICON = { snuff: 'ui/icon_win_snuff.svg', harvest: 'ui/icon_win_harvest.svg', procession: 'ui/icon_win_procession.svg', constellation: 'ui/icon_win_constellation.svg' };
const COLORS = ['var(--color-dusk)', 'var(--color-dawn)'];
let hudKey = '';
function hud() {
  const m = match!; if ($('#hud').hidden) return;
  const s = m.s, w = m.w;
  const pr = progress(s, w);
  const secs = Math.floor(s.tick / 60);
  const key = `${secs}|${s.wicks}|${s.hearth}|${s.stones.map((x) => x.owner)}|${Math.round(s.beetle.x / 2560)}|${s.cTeam}|${Math.floor(s.cT / 60)}`;
  if (key === hudKey) return; hudKey = key;
  $('#clock').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const clockOf = (ticks: number) => `${Math.floor(ticks / 3600)}:${String(Math.floor(ticks / 60) % 60).padStart(2, '0')}`;
  const sub = s.tick >= w.tun.daybreak ? 'Overtime: the first team to pull ahead wins'
    : s.tick >= w.tun.moonsetStart ? `Moonset: deposits count double · at ${clockOf(w.tun.daybreak)} the team furthest ahead wins` : isOnline() ? `Room ${net!.room?.code ?? ''} · phones can join any time` : settings.mode === 'watch' && !filming ? `Watching · speed ×${speed}` : '';
  $('#sub').textContent = s.cTeam >= 0 ? `${TEAM[s.cTeam] === 'dusk' ? 'Dusk' : 'Dawn'} constellation ${Math.ceil((w.tun.stoneHold - s.cT) / 60)}s` : sub;
  document.querySelectorAll<HTMLElement>('#hud .side').forEach((el) => {
    const t = Number(el.dataset.team);
    el.querySelector('.wicks')!.innerHTML = Array.from({ length: wicksFor(w, s.players, t) }, (_, i) => `<img class="h-[1.95cqw] w-[1.3cqw]" src="ui/${i < s.wicks[t] ? 'wick_lit' : 'wick_out'}.svg" alt="">`).join('');
    const p = pr[t];
    const race = (k: keyof typeof ICON, v: number, label: string) => `<span class="flex items-center gap-[.3cqw] whitespace-nowrap font-display text-[clamp(9px,1.15cqw,17px)] font-semibold${v >= 0.75 ? ' text-seed' : ''}" title="${k}"><img class="size-[1.6cqw] opacity-90" src="${ICON[k]}" alt="${k}"><span class="h-[.55cqw] w-[4.2cqw] overflow-hidden rounded-full bg-[#1b2d36] @max-3xl:hidden"><i class="block h-full" style="width:${Math.round(v * 100)}%;background:${COLORS[t]}"></i></span>${label}</span>`;
    el.querySelector('.races')!.innerHTML = [
      race('harvest', p.harvest, `${s.hearth[t]}/${w.tun.sockets}`),
      race('procession', p.procession, `${Math.round(p.procession * 100)}%`),
      race('constellation', p.constellation, `${s.stones.filter((x) => x.owner === t).length}/3`),
    ].join('');
  });
  if (ren.debug) {
    const ns = isOnline() ? session().stats : null;
    $('#debug').textContent = `v${BUILD_LABEL} · tick ${s.tick} hash ${hashState(s)}\n` + (ns ? `net: confirmed ${ns.confirmed} · rollbacks ${ns.rollbacks} (max ${ns.maxDepth}) · stalls ${ns.stalls} · ahead ${ns.advantage}\n` : '') + m.bots.map((b, i) => `${i} ${TEAM[s.players[i].team]} ${s.players[i].form} ${b ? `${b.p.id}: ${b.intent}` : 'HUMAN'}`).join('\n');
  }
}

let bannerTimer = 0;
function banner(text: string, ms = 0, small = '') {
  if (filming) return; // the film draws its own titles
  const b = $('#banner');
  b.innerHTML = text ? `${text}${small ? `<small class="block font-display text-[clamp(13px,1.6cqw,28px)] font-semibold opacity-90">${small}</small>` : ''}` : '';
  b.classList.toggle('opacity-100', !!text);
  clearTimeout(bannerTimer);
  if (ms) bannerTimer = window.setTimeout(() => b.classList.remove('opacity-100'), ms);
}
function toast(text: string, team = -1) {
  if (filming) return; // timed by the wall clock; the film draws its own feed
  const t = document.createElement('div');
  t.className = `max-w-full truncate rounded-full bg-[#040a10]/75 px-[1cqw] py-[.15cqw] font-display text-[clamp(9px,.95cqw,15px)] font-semibold animate-toast ${team === 0 ? 'text-dusk' : team === 1 ? 'text-dawn' : 'text-ink'}`; t.textContent = text;
  const box = $('#toasts'); box.prepend(t);
  while (box.children.length > 3) box.lastElementChild!.remove();
  setTimeout(() => t.remove(), 3300);
}
/** One-time explanations for the local player, shown in the same feed but wrapped and kept longer. */
const tipsShown = new Set<string>();
function tip(key: string, text: string) {
  if (tipsShown.has(key) || settings.mode === 'watch') return;
  tipsShown.add(key);
  const t = document.createElement('div');
  t.className = 'max-w-full rounded-2xl border border-seed/40 bg-[#040a10]/85 px-[1cqw] py-[.3cqw] text-center font-sans text-[clamp(10px,.95cqw,15px)] leading-snug text-ink animate-[toast_7s_ease_forwards]';
  t.textContent = text;
  const box = $('#toasts'); box.prepend(t);
  while (box.children.length > 3) box.lastElementChild!.remove();
  setTimeout(() => t.remove(), 7100);
}
/** ticks -> seconds for player-facing text (3.5, 12) */
const secs = (ticks: number) => String(Math.round(ticks / 30) / 2);
/** the rules text in the menu quotes tuning numbers: fill them from data/tuning.json so they never drift */
function fillRuleNumbers() {
  const t = compileTuning(tuningJson);
  const v: Record<string, string> = { wicks: String(t.wicks), bigWicks: String(t.bigWicks), bigTeam: `${t.bigTeam}v${t.bigTeam}`, sockets: String(t.sockets), light: secs(t.stoneLight), hold: secs(t.stoneHold),
    moonset: `${Math.floor(t.moonsetStart / 3600)}:${String(Math.floor(t.moonsetStart / 60) % 60).padStart(2, '0')}`, daybreak: `${Math.floor(t.daybreak / 3600)}:${String(Math.floor(t.daybreak / 60) % 60).padStart(2, '0')}` };
  document.querySelectorAll<HTMLElement>('[data-tun]').forEach((el) => { el.textContent = v[el.dataset.tun!] ?? el.textContent; });
}
fillRuleNumbers();
function tipsForTick() {
  const m = match!; const s = m.s;
  for (const l of locals) {
    const p = s.players[l.slot]; if (!p.alive) continue;
    const onStone = s.stones.some((st) => st.progTeam === p.team && st.prog > 0 && Math.abs(st.x - p.x) < 40 * 256 && Math.abs(st.y - p.y) < 30 * 256);
    if (onStone) tip('stone', `Lighting a moonstone: stay on it for ${secs(m.w.tun.stoneLight)} seconds. Light all three and hold them for ${secs(m.w.tun.stoneHold)} seconds to win (constellation).`);
    if (p.carrying) tip('seed', `Got a seed! Bring it to your hearth (${m.w.tun.sockets} fill it and win), or stand still at a kiln your Matriarch claimed to become an Ember.`);
    if (p.riding) tip('ride', 'Riding the beetle: it carries you toward your gate (getting there wins). Press Jump to hop off.');
  }
}
const NAME = ['Dusk', 'Dawn'];
const BUSY: Record<string, string> = { down: 'taken out', answering: 'answering another call', diving: 'mid-dive', dueling: 'fighting the rival Matriarch' };
const this_name = (slot: number) => ren.labels[slot] ?? `A ${NAME[match!.s.players[slot].team]} ${match!.s.players[slot].form === 'glimmer' ? 'Glimmer' : match!.s.players[slot].form === 'gossamer' ? 'Gossamer' : 'Ember'}`;
const KILN = { lance: 'Lance kiln', flare: 'Flare kiln', gossamer: 'Gossamer kiln' };
function narrate(ev: Ev[]) {
  const s = match!.s;
  const you = (slot: number) => locals.some((l) => l.slot === slot);
  for (const e of ev) {
    const team = (slot: number) => s.players[slot].team;
    switch (e.e) {
      case 'kiln_claimed': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} claimed the ${KILN[s.kilns[e.kiln as number].type]}`, e.team === 'dusk' ? 0 : 1); break;
      case 'whiff': if (you(e.slot as number)) tip('whiff', 'Missed dive: until you can dive again you have no answer, and any dive from the rival Matriarch lands. Land your dives or keep your distance.'); break;
      case 'stone_lit': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} lit a moonstone`, e.team === 'dusk' ? 0 : 1); break;
      case 'wick_lost': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} Matriarch snuffed: ${e.left} wick${e.left === 1 ? '' : 's'} left`, e.team === 'dusk' ? 0 : 1); break;
      case 'beetle_mount': toast(`${NAME[team(e.slot as number)]} rides the beetle${you(e.slot as number) ? ' (you)' : ''}`, team(e.slot as number)); break;
      case 'transform': if (you(e.slot as number)) {
        if (e.form === 'gossamer') tip('gossamer', 'Gossamer: you run faster and still carry seeds. Take a seed to a Lance or Flare kiln to add a weapon and keep the speed.');
        else if (e.swift && tipsShown.has('ember')) tip('swift-ember', 'Swift Ember: weapon and speed stacked.');
        else tip('ember', `${e.form === 'lance' ? 'Lance' : 'Flare'} Ember: you fly and fight. You can still grab seeds: bring them home, or spend one at a kiln for speed or the other weapon (you fly slower while carrying, but can still fight). Hold Down on the beetle to ride it, and hover over a moonstone to light it.${e.swift ? ' You kept your speed.' : ''} Taken out, you start over as a Glimmer.`);
      } break;
      case 'kill': if (you(e.victim as number)) toast(`You were taken out by ${e.cause}`); break;
      case 'moonset': banner('Moonset', 2200, 'Deposits count double, the beetle hurries'); break;
      case 'overtime': banner('Overtime', 2200, 'Dead even at daybreak: the first team to pull ahead wins'); break;
      case 'ping': {
        const sl = e.slot as number, tm = team(sl);
        const queenIsYou = s.players.some((q) => q.team === tm && q.form === 'matriarch' && you(q.slot));
        if (you(sl)) toast(e.busy ? `Pinged, but your Matriarch is busy (${BUSY[e.busy as string] ?? e.busy})` : e.auto ? 'Called your Matriarch to claim this kiln' : 'Pinged your Matriarch', tm);
        else if (queenIsYou) toast(e.auto ? `${this_name(sl)} is waiting at a kiln for you to claim` : `${this_name(sl)} needs you`, tm);
      } break;
      case 'ping_end': if (you(e.slot as number) && e.why === 'expired') toast('Your ping ran out', team(e.slot as number)); break;
      case 'report': if (you(e.slot as number)) toast(`Report marked at ${Math.floor(s.tick / 3600)}:${String(Math.floor(s.tick / 60) % 60).padStart(2, '0')} in the match log.`); break;
    }
  }
}

function showEnd() {
  const m = match!; const s = m.s;
  endShown = true;
  const win = s.winner as Team;
  const how: Record<string, string> = { snuff: 'snuffed the rival Matriarch', harvest: 'filled their hearth', procession: 'rode the beetle home', constellation: 'held every moonstone',
    daybreak: s.endTick >= m.w.tun.daybreak + m.w.tun.overtime ? 'won the coin toss after a dead-even overtime' : s.endTick > m.w.tun.daybreak ? 'pulled ahead in overtime' : 'was furthest ahead at daybreak' };
  $<HTMLImageElement>('#endCrest').src = `ui/crest_${TEAM[win]}.svg`;
  const mine = viewerTeam >= 0 ? (win === viewerTeam ? 'You win! ' : 'You lose. ') : '';
  $('#endTitle').textContent = `${mine}${NAME[win]} wins`;
  $('#endSub').textContent = `${NAME[win]} ${how[s.winBy]} at ${Math.floor(s.tick / 3600)}:${String(Math.floor(s.tick / 60) % 60).padStart(2, '0')}`;
  const count = (f: (l: Record<string, unknown>) => boolean) => [0, 1].map((t) => m.log.filter((l) => l.t === 'ev' && f(l as Record<string, unknown>) && (l as Record<string, unknown>).team === TEAM[t]).length);
  const kills = [0, 1].map((t) => m.log.filter((l) => l.t === 'ev' && (l as Record<string, unknown>).e === 'kill' && s.players[(l as Record<string, unknown>).by as number]?.team === t).length);
  const deps = count((l) => l.e === 'deposit');
  const stones = count((l) => l.e === 'stone_lit');
  $('#endStats').innerHTML = `<tr><th></th><th style="color:var(--color-dusk)">Dusk</th><th style="color:var(--color-dawn)">Dawn</th></tr>
    <tr><th>Takedowns</th><td>${kills[0]}</td><td>${kills[1]}</td></tr>
    <tr><th>Seeds deposited</th><td>${deps[0]}</td><td>${deps[1]}</td></tr>
    <tr><th>Moonstones lit</th><td>${stones[0]}</td><td>${stones[1]}</td></tr>
    <tr><th>Wicks left</th><td>${s.wicks[0]}</td><td>${s.wicks[1]}</td></tr>`;
  resetButtons();
  $('#lobby').hidden = true; // the match may end while this screen has the room open over it
  $('#endNote').textContent = isOnline() ? 'Rematch starts again with the same map and positions, for everyone in the room.' : '';
  $('#end').hidden = false;
}

function saveLog(m: Game) {
  const logs = store.get<string[]>('logs', []);
  logs.unshift(m.ndjson());
  store.set('logs', logs.slice(0, 3));
}

/** opt-in: send the finished log to the relay so balance work sees real matches (AGENTS.md §6) */
function shareLog(m: Game) {
  if (!settings.share) return;
  void uploadLog(httpBase(), m.ndjson()).then((id) => { if (id && endShown) $('#endNote').textContent += ' Match log shared, thanks.'; });
}

// ------------------------------------------------------------------ report a problem (F8, pause menu)
let reportPaused = false;
function openReport() {
  if (!match || attract || !locals[0] || !$('#report').hidden) return;
  reportPaused = paused; paused = true;
  $<HTMLTextAreaElement>('#reportNote').value = '';
  $('#report').hidden = false;
  $<HTMLTextAreaElement>('#reportNote').focus();
}
function closeReport() {
  $('#report').hidden = true;
  paused = reportPaused && !$('#pause').hidden; last = performance.now();
}
function sendReport(note: string) {
  const m = match; const l = locals[0]; if (!m || !l) return;
  input.pulse(l.devs[0], B.REPORT);          // the marker travels in the input log, so a replay has it too
  m.mark(l.slot, 'report', note);             // and the note goes next to it
  if (isOnline()) net!.report(note, l.slot);          // the relay saves its canonical log right away
  if (settings.share) void uploadLog(httpBase(), m.ndjson());
  if (!isOnline()) toast(settings.share ? 'Thanks: report sent with the match log.' : 'Thanks: report saved in the match log (copy it from the pause menu).');
}

// ------------------------------------------------------------------ rooms (docs/GDD.md §12)
// A room holds screens and phones. Every screen runs the same match in lockstep (rollback). Each screen sends the
// input of its own players (keyboard, gamepads) and of the phones attached to it; phones look at a screen.
/** the player the next free slot you tap goes to: you by default, or a player added on this screen */
let seatName = '';

function netMsg(text: string) { $('#netMsg').textContent = text; }
function netName(): string {
  const v = $<HTMLInputElement>('#netName').value.trim().slice(0, 16);
  if (!v) { netMsg('Pick a name first.'); $<HTMLInputElement>('#netName').focus(); return ''; }
  store.set('name', v); return v;
}

/** the controller page for a room: phones that open it attach to `display`. Uses the LAN address when this page is on localhost.
 *  It always names the relay, so a phone reaches the same one this screen uses (same origin, :8787 in dev, or a custom URL). */
function padLink(code: string, display?: number, lan?: string): string {
  const u = new URL('pad.html', location.href);
  u.search = ''; u.hash = '';
  const local = (h: string) => ['localhost', '127.0.0.1', '[::1]'].includes(h);
  if (local(u.hostname) && lan) u.hostname = lan;
  u.searchParams.set('room', code);
  if (display) u.searchParams.set('d', String(display));
  const r = new URL(relayUrl()); if (local(r.hostname) && lan) r.hostname = lan;
  u.searchParams.set('relay', r.toString());
  return u.toString();
}

function bindLobby() {
  const url = $<HTMLInputElement>('#netUrl');
  url.value = relayUrl();
  url.addEventListener('change', () => { store.set('relay', url.value.trim() === DEFAULT_RELAY ? '' : url.value.trim()); });
  $<HTMLInputElement>('#netName').value = store.get('name', '');
  $('#asScreenRow').hidden = !HANDHELD;
  const code = new URLSearchParams(location.search).get('room');
  if (code) { $<HTMLInputElement>('#netCode').value = code.toUpperCase().slice(0, 4); settings.mode = 'room'; }
  document.querySelectorAll<HTMLElement>('[data-net]').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return;
    const v = Number(b.dataset.v);
    if (seg.dataset.net === 'roomMap') { net?.map(b.dataset.v!); return; }
    if (seg.dataset.net === 'size') { netSize = v; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }
    else net?.size(v);
  }));
  $('#slots').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-slot]'); const r = net?.room; if (!b || !r) return;
    const i = Number(b.dataset.slot), sl = r.slots[i];
    if (sl.mine) net!.claim(i);                                  // give it back
    else if (!sl.owner) net!.claim(i, seatName || store.get('name', 'Player')); // seat (or move) a player of this screen
  });
  $('#reportForm').addEventListener('submit', (e) => { e.preventDefault(); const note = $<HTMLTextAreaElement>('#reportNote').value.trim(); closeReport(); sendReport(note); });
}

function openLobby() {
  $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true; $('#hud').hidden = true;
  $('#lobby').hidden = false;
  netMsg('');
  renderRoom();
  if (!net?.room) ($('#netName') as HTMLInputElement).value ? $<HTMLInputElement>('#netCode').focus() : $<HTMLInputElement>('#netName').focus();
}

function connect(): NetClient {
  const url = relayUrl();
  if (net && !net.closed && net.url === url) return net;
  net?.close(); closePadLinks();
  const c = new NetClient(url);
  net = c; seatName = '';
  netMsg('Connecting…');
  c.onRoom = (r) => {
    if (net !== c) return;
    if (r.sim !== simBuild()) { netMsg(`The relay at ${url} runs a different build of the game (${r.sim ?? 'an old one'}, this page is ${simBuild()}), so matches won't end or rematch there. Restart it with npm run relay.`); return; }
    if (!rematchWanted) netMsg('');
    if (r.host) store.set('roomCode', r.code); // host again later (or after the relay restarts) and the room gets this code back
    if (isOnline() && !session().ended) { roomPlayers(r); if (!$('#lobby').hidden) renderRoom(); } else renderRoom();
    tryRematch();
  };
  c.onStart = (s, _mine, late) => {
    if (net !== c) return;
    attract = false; endShown = false; paused = false; speed = 1; rematchWanted = false; catching = false; desyncSeen = false;
    $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true;
    // a screen joining mid-match stays in the room view (the match catches up behind it) so its players can take over a bot
    $('#lobby').hidden = !late; $('#hud').hidden = late;
    padHeld.clear(); padTap.clear(); padSent.clear(); padBuzz.clear(); padHeard.clear();
    roomPlayers(c.room!);
    begin(s, late ? 0 : COUNTDOWN);
    if (late) { netMsg(''); renderRoom(); }
    ren.labels = c.room!.slots.map((sl) => sl.owner ?? null);
  };
  c.onPad = (slot, b, n) => { if (net === c) padIn(slot, b, n); };
  // a phone offers a direct link; answer it (a new offer from the same phone replaces its old link)
  c.onSig = (from, raw) => {
    if (net !== c || !p2pSupported()) return;
    const d = raw as Sig;
    let l = padLinks.get(from);
    if (d && typeof d === 'object' && 'sdp' in d && d.sdp?.type === 'offer' && d.g !== l?.gen) {
      l?.close();
      const nl = new PadLink(false, c.room?.ice, d.g, (x) => c.sig(x, from));
      nl.onMessage = (m) => { if (padLinks.get(from) === nl && m.t === 'p') { const s = slotOfPid(from); if (s >= 0) padIn(s, m.b, m.n); } };
      nl.onClose = () => { if (padLinks.get(from) === nl) padLinks.delete(from); };
      nl.onOpen = () => { const s = slotOfPid(from); if (s >= 0) padSent.delete(s); }; // resend the phone's view over the link
      padLinks.set(from, l = nl);
    }
    l?.receive(d);
  };
  c.onError = (msg) => { if (net !== c) return; netMsg(msg); if (isOnline()) toast(msg); };
  c.onClose = () => { if (net !== c) return; if (isOnline() && !session().ended) toast('Lost the connection to the relay.'); else netMsg(`Can't reach the relay at ${relayUrl()}. Start it with npm run relay.`); };
  c.onDrop = (slot, name) => { if (isOnline()) toast(`${name} left: a bot takes over`, match!.s.players[slot]?.team ?? -1); };
  c.onHand = (slot, human, _mine, name) => { if (human && name && isOnline()) toast(`${name} takes over the ${NAME[match!.s.players[slot].team]} ${match!.header.slots[slot].role === 'matriarch' ? 'Matriarch' : 'Glimmer'}`, match!.s.players[slot].team); };
  c.onDesync = (tick) => { desyncSeen = true; toast(`Desync at tick ${tick}: saved on the relay for debugging.`); tryRematch(); };
  c.onSaved = (what) => { if (what === 'report') toast('The relay saved your report.'); };
  return c;
}

/** Rematch: start once the relay has closed the last match (it does so when every input up to the win is in) */
function tryRematch() {
  const r = net?.room;
  if (!rematchWanted || !r || (r.playing && !desyncSeen)) return;
  rematchWanted = false;
  if (r.slots.some((x) => x.owner)) net!.start(); else netMsg('Take a slot, or scan with a phone, to start.');
}

/** this screen's players: keyboard and gamepad players get devices, phone players get their phone's buttons */
function roomPlayers(r: RoomMsg) {
  const here = r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.owner && sl.display === r.me.display);
  const keys = here.filter(({ sl }) => !sl.phone);
  const next = new Set(here.filter(({ sl }) => sl.phone).map(({ i }) => i));
  for (const s of phoneSlots) if (!next.has(s)) { padHeld.delete(s); padTap.delete(s); padSent.delete(s); padHeard.delete(s); }
  phoneSlots = next;
  locals = keys.map(({ i }, k) => ({ slot: i, devs: devicesFor(k, keys.length) }));
  ren.locals = locals.map((l) => l.slot);
  viewerTeam = locals.length === 1 ? r.slots[locals[0].slot].team : -1;
  if (isOnline()) ren.labels = r.slots.map((sl) => sl.owner ?? null);
}
/** one player on a screen gets every device; two split the keyboard (and the first two gamepads); more get a gamepad each */
function devicesFor(k: number, n: number): Device[] {
  if (n === 1) return ['kbAny', 'pad0', 'touch'];
  return k === 0 ? ['kb1', 'pad0'] : k === 1 ? ['kb2', 'pad1'] : [`pad${k}` as Device];
}
const DEVICE_NAME = (k: number, n: number) => n === 1 ? 'keyboard or gamepad' : k === 0 ? 'WASD or gamepad 1' : k === 1 ? 'arrows or gamepad 2' : `gamepad ${k + 1}`;

function renderRoom() {
  const r = net?.room;
  $('#lobbyJoin').hidden = !!r; $('#lobbyRoom').hidden = !r;
  if (!r) return;
  $('#roomCode').textContent = r.code;
  // phones scan this screen's own code, so they play on this screen
  const url = padLink(r.code, r.me.display, r.lan);
  const qr = $('#roomQr');
  if (qr.dataset.url !== url) { qr.innerHTML = renderSVG(url, { border: 1 }); qr.dataset.url = url; qr.querySelector('svg')?.setAttribute('class', 'size-full'); }
  $('#roomQrUrl').textContent = url.replace(/^https?:\/\//, '');
  const screen = (id?: number) => { const d = r.displays.find((x) => x.id === id); return d ? (d.me ? 'this screen' : d.label) : ''; };
  const roleName = (role: string) => role === 'matriarch' ? 'Matriarch' : 'Glimmer';
  const col = (team: number) => r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.team === team).map(({ sl, i }) =>
    `<button type="button" data-slot="${i}" class="flex min-h-12 items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left text-sm cursor-pointer ${sl.mine ? 'border-seed bg-seed/15 text-ink' : sl.owner ? 'border-white/15 bg-deep text-ink cursor-default' : 'border-dashed border-white/20 bg-transparent text-mute hover:bg-white/5'}" ${sl.owner && !sl.mine ? 'disabled' : ''}>
      <span class="shrink-0 font-bold" style="color:${COLORS[team]}">${roleName(sl.role)}</span>
      <span class="min-w-0 text-right">${sl.owner ? `<span class="block truncate">${esc(sl.owner)}</span><span class="block truncate text-xs text-mute">${sl.phone ? '📱 ' : ''}${esc(screen(sl.display))}</span>` : 'Bot · take slot'}</span></button>`).join('');
  $('#slots').innerHTML = `<div class="flex flex-col gap-2"><b class="font-display text-dusk">Dusk</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">Dawn</b>${col(1)}</div>`;
  // players on this screen
  const mine = r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.mine && !sl.phone);
  const you = store.get('name', 'Player');
  if (!seatName) seatName = you;
  const moving = mine.some(({ sl }) => sl.owner === seatName);
  $('#seatHint').textContent = r.playing ? `A match is on: tap a bot to take it over as ${seatName} right now, or tap your slot to give it back to its bot. Map, size and positions change after the match.` : !mine.length
    ? `Tap a free slot to play on this screen as ${seatName}. With no players here, this screen just shows the match (a TV).`
    : `On this screen: ${mine.map(({ sl }, k) => `${sl.owner} (${DEVICE_NAME(k, mine.length)})`).join(', ')}. Tap a free slot to ${moving ? 'move' : 'seat'} ${seatName}; tap a player's slot to give it back.`;
  $('[data-act=watchOnly]').hidden = !mine.length;
  $('#roomScreens').textContent = `Screens: ${r.displays.map((d) => `${d.label}${d.me ? ' (this one)' : ''}`).join(', ')} · Phones: ${r.players.join(', ') || 'none yet'}`;
  // map, size and positions change between matches; mid-match only taking over a bot (or giving a slot back) does
  const live = r.playing;
  const watching = isOnline() && !session().ended; // this screen runs the match that is on
  document.querySelectorAll<HTMLButtonElement>('[data-net=roomSize] button').forEach((b) => { b.disabled = live; b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size)); });
  document.querySelectorAll<HTMLButtonElement>('[data-net=roomMap] button').forEach((b) => { b.disabled = live; b.setAttribute('aria-pressed', String(b.dataset.v === r.map)); });
  document.querySelectorAll<HTMLButtonElement>('#arrangeRow button').forEach((b) => { b.disabled = live || r.slots.filter((x) => x.owner).length === 0; });
  if (!watching) previewMap(r.map);
  const start = $<HTMLButtonElement>('#netStart');
  if (live) {
    start.disabled = !watching;
    start.textContent = watching ? 'Back to match' : 'A match is on: joining it…';
    start.dataset.act = 'resumeMatch';
  } else {
    start.disabled = !r.slots.some((s) => s.owner);
    start.textContent = start.disabled ? 'Take a slot, or scan with a phone, to start' : 'Start match';
    start.dataset.act = 'netStart';
  }
  if (['localhost', '127.0.0.1'].includes(location.hostname) && !r.lan) netMsg('The relay found no local network address, so phones may not reach this page.');
}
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
  const buzz = (slot: number, ms: number) => { if (phoneSlots.has(slot)) padBuzz.set(slot, Math.max(padBuzz.get(slot) ?? 0, ms)); };
  for (const e of ev) {
    if (e.e === 'kill') { buzz(e.victim as number, 300); buzz(e.by as number, 60); }
    else if (e.e === 'deposit' || e.e === 'transform' || e.e === 'beetle_mount') buzz(e.slot as number, 50);
    else if (e.e === 'kiln_claimed') buzz(e.slot as number, 40);
    else if (e.e === 'seed_picked' || e.e === 'spawn') buzz(e.slot as number, 20);
    else if (e.e === 'win') for (const i of phoneSlots) buzz(i, s.players[i].team === TEAM.indexOf(e.team as 'dusk' | 'dawn') ? 400 : 150);
    else if (e.e === 'ping') { buzz(e.slot as number, e.busy ? 120 : 40); if (e.busy) padBusy.set(e.slot as number, s.tick + 120); }
  }
  for (const i of phoneSlots) {
    const p = s.players[i];
    const call = (padBusy.get(i) ?? 0) > s.tick ? 'busy' : p.ping > 0 ? 'coming' : undefined;
    const bk = beetleAction(s, match!.w, p, 100 * 256);
    const d: PadView = { team: p.team, form: p.form, alive: p.alive, carrying: !!p.carrying, riding: !!p.riding, ...(call ? { call } : {}), ...(bk ? { beetle: bk } : {}), ...(session().ended ? { won: s.winner as Team } : {}) };
    const key = JSON.stringify(d), b = padBuzz.get(i);
    if (key === padSent.get(i) && !b) continue;
    padSent.set(i, key); padBuzz.delete(i);
    const pid = net!.room?.slots[i]?.pid;
    const l = pid === undefined ? undefined : padLinks.get(pid);
    if (!(l?.healthy && l.send({ t: 'fb', d, buzz: b }))) net!.fb(i, d, b);
  }
}

// ------------------------------------------------------------------ agent hooks (AGENTS.md §5)
Object.assign(window, {
  lanternfall: {
    get match() { return match; },
    ascii: () => match && observeAscii(match.s, match.w),
    hash: () => match && hashState(match.s),
    log: () => match?.ndjson(),
    get net() { return net; },
    pause: () => { paused = true; }, resume: () => { paused = false; },
    step: (n = 1) => { for (let i = 0; i < n; i++) tick(); ren.draw(match!.s, 1, viewerTeam); return match!.s.tick; },
    savedLogs: () => store.get<string[]>('logs', []),
  },
});

// dev only: the hook tools/video/record.ts films matches through. Never in a production build.
if (import.meta.env.DEV) (window as unknown as { __film: unknown }).__film = {
  /** a bot match on `map`, HUD on, no menus, no countdown; the page stops running it in real time */
  start(o: { seed: number; map: string; size: number; tier: Tier }) {
    filming = true; settings.mode = 'watch';
    attract = false; endShown = false; paused = false; speed = 1; locals = []; viewerTeam = -1; ren.labels = [];
    for (const id of ['#menu', '#end', '#pause', '#lobby', '#loading']) $(id).hidden = true;
    $('#hud').hidden = false; hudKey = '';
    begin(Match.create(o.seed, lineup(o.seed, o.size, [], [o.tier, o.tier]), 'web', o.map), 0);
    const m = match as Match;
    return { players: m.s.players.map((p) => ({ slot: p.slot, team: p.team, role: p.role })), map: m.w.map.id, tun: m.w.tun };
  },
  /** advance `n` ticks; returns their events and where everyone is (world px) */
  step(n: number) {
    filmEv = [];
    for (let i = 0; i < n; i++) tick();
    const s = match!.s;
    return {
      ev: filmEv, tick: s.tick, winner: s.winner, winBy: s.winBy, hearth: s.hearth, wicks: s.wicks, beetle: Math.round(s.beetle.x / 256),
      players: s.players.map((p) => ({ x: Math.round(p.x / 256), y: Math.round(p.y / 256), form: p.form, alive: p.alive, carrying: p.carrying, riding: p.riding })),
      stones: s.stones.map((x) => ({ x: Math.round(x.x / 256), y: Math.round(x.y / 256), owner: x.owner })),
      kilns: s.kilns.map((x) => ({ x: Math.round(x.x / 256), y: Math.round(x.y / 256), type: x.type, owner: x.owner })),
    };
  },
  /** draw the current tick; `cam` zooms the playfield onto world point (x, y) */
  draw(cam?: { x: number; y: number; zoom: number }) {
    const st = ren.app.stage, z = cam?.zoom ?? 1;
    st.scale.set(z);
    st.position.set(cam ? 960 - cam.x * z : 0, cam ? 540 - cam.y * z : 0);
    ren.draw(match!.s, 1, viewerTeam);
    hud();
  },
};

boot().catch((e) => { $('#loadMsg').textContent = `Failed to load: ${e instanceof Error ? e.message : String(e)}`; console.error(e); });
