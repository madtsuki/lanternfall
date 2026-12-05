/// <reference types="vite/client" />
// Browser client: menus, fixed-timestep loop, local devices, HUD. The sim and bots are the same code the CLI runs.
import './style.css';
import { Renderer, Asset } from './render';
import { Input, Device, mountTouch } from './input';
import { Sfx } from './audio';
import { Match, lineup, SlotSpec } from '../net/match';
import { RollbackSession } from '../net/rollback';
import { NetClient, uploadLog } from '../net/online';
import { B, TEAM, Ev, progress, hashState, Team } from '../sim/sim';
import { observeAscii } from '../sim/observe';
import { renderSVG } from 'uqr';
import type { PadView } from '../net/protocol';
import { isHandheld } from './device';
import type { Tier } from '../ai/bot';

const BASE = import.meta.env.BASE_URL;
const TOUCH = matchMedia('(pointer: coarse)').matches;
/** on-screen buttons only while a human is playing, never over menus */
const syncTouch = () => { $('#touch').hidden = !(TOUCH && !attract && settings.mode !== 'watch' && $('#menu').hidden && $('#pause').hidden && $('#end').hidden); };
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const TICK_MS = 1000 / 60;
const COUNTDOWN = 180;

type Mode = 'solo' | 'couch' | 'online' | 'party' | 'watch';
interface Settings { mode: Mode; team: Team; role: 'glimmer' | 'matriarch'; size: number; tier: Tier; share: boolean }
/** a local match and an online rollback session look the same to the client */
type Game = Match | RollbackSession;
interface Local { slot: number; devs: Device[] }

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('lanternfall.' + k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('lanternfall.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const settings: Settings = { mode: 'solo', team: 0, role: 'glimmer', size: 4, tier: 'silver', share: false, ...store.get<Partial<Settings>>('settings', {}) };
/** phones and tablets are controllers, not the big screen: they don't host TV rooms */
const HANDHELD = isHandheld();
if (HANDHELD && settings.mode === 'party') settings.mode = 'solo';
const input = new Input();
const sfx = new Sfx();
const ren = new Renderer();

let match: Game | null = null;
let net: NetClient | null = null;
let netSize = 3;
let endPending = false;
const isOnline = () => !!net && !!match && match === net.session;
const session = () => match as RollbackSession;
const DEFAULT_RELAY = (import.meta.env.VITE_RELAY_URL as string | undefined) ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname || 'localhost'}:8787/ws`;
const relayUrl = () => store.get<string>('relay', '') || DEFAULT_RELAY;
const httpBase = () => relayUrl().replace(/^ws/, 'http').replace(/\/ws\/?$/, '');
let locals: Local[] = [];
/** party mode: this screen runs a local Match and phones send their buttons through the relay */
let party: NetClient | null = null;
let partyLive = false;
const padHeld = new Map<number, number>(), padTap = new Map<number, number>();
const padSent = new Map<number, string>(), padBuzz = new Map<number, number>();
const isParty = () => !!party && partyLive && !!match && match instanceof Match;
let attract = true;
let paused = false;
let countdown = 0;
let speed = 1;
let acc = 0, last = performance.now();
let endShown = false;
let viewerTeam = -1;
let audioReady = false;
let sfxIds: string[] = [];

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
  if (HANDHELD) $('.seg[data-k=mode] button[data-v=party]').hidden = true;
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return;
      const v = b.dataset.v!;
      (settings as unknown as Record<string, unknown>)[k] = k === 'size' || k === 'team' ? Number(v) : v;
      store.set('settings', settings); syncMenu();
    });
  });
  $('#play').addEventListener('click', play);
  const share = $<HTMLInputElement>('#share');
  share.checked = settings.share;
  share.addEventListener('change', () => { settings.share = share.checked; store.set('settings', settings); });
  bindLobby();
  bindParty();
  document.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act!, b)));
  input.onKey = (code) => {
    if (code === 'Escape' && !$('#report').hidden) { closeReport(); return; }
    if (code === 'Escape' && match && !attract) { if (endShown) return; paused ? act('resume') : pause(); }
    if (code === 'F1') { ren.debug = !ren.debug; $('#debug').hidden = !ren.debug; }
    if (code === 'F8' && match && !attract && locals[0]) openReport();
    if (settings.mode === 'watch' && !attract && ['Digit1', 'Digit2', 'Digit3'].includes(code)) { speed = [1, 2, 4][Number(code.slice(5)) - 1]; toast(`Speed ×${speed}`); }
    if ((code === 'Enter' || code === 'Space') && !$('#menu').hidden && document.activeElement === document.body) play();
  };
  syncMenu();
}

function play() { ensureAudio(); settings.mode === 'online' ? openLobby() : settings.mode === 'party' ? openParty() : startMatch(); }

function syncMenu() {
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.k as keyof Settings;
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(String(settings[k]) === b.dataset.v)));
  });
  const watch = settings.mode === 'watch';
  // every row stays in place in every mode (no layout shift); rows a mode doesn't use are disabled, not hidden
  const off: Record<string, boolean> = {
    team: watch || settings.mode === 'party' || settings.mode === 'online',
    role: watch || settings.mode === 'party' || settings.mode === 'online',
    size: settings.mode === 'online',  // the online room picks its size in the lobby
    tier: settings.mode === 'online',  // online bots are always silver
  };
  for (const k of Object.keys(off)) {
    const seg = $(`.seg[data-k=${k}]`);
    seg.querySelectorAll('button').forEach((b) => { b.disabled = off[k]; });
    seg.previousElementSibling?.classList.toggle('opacity-45', off[k]);
  }
  $('#play').textContent = watch ? 'Watch' : settings.mode === 'couch' ? 'Play couch match' : settings.mode === 'online' ? 'Host or join a room' : settings.mode === 'party' ? 'Open a room for phones' : 'Play';
  onlineUi(settings.mode === 'online');
}

/** show [data-online] and hide [data-offline] elements, or the reverse */
function onlineUi(on: boolean) {
  document.querySelectorAll<HTMLElement>('[data-offline]').forEach((el) => { el.hidden = on; });
  document.querySelectorAll<HTMLElement>('[data-online]').forEach((el) => { el.hidden = !on; });
}

function showMenu() { $('#menu').hidden = false; $('#pause').hidden = true; $('#end').hidden = true; $('#hud').hidden = true; $('#lobby').hidden = true; $('#party').hidden = true; syncMenu(); }

function act(a: string, btn?: HTMLButtonElement) {
  if (a === 'resume') { paused = false; $('#pause').hidden = true; last = performance.now(); }
  if (a === 'restart') {
    $('#pause').hidden = true; $('#end').hidden = true;
    if (net && match === net.session) { paused = false; startAttract(); openLobby(); }
    else if (party) { paused = false; endParty(); startAttract(); openParty(); }
    else startMatch();
  }
  if (a === 'menu') { $('#pause').hidden = true; $('#end').hidden = true; paused = false; net?.close(); net = null; closeParty(); startAttract(); showMenu(); }
  if (a === 'partyBack') { closeParty(); showMenu(); }
  if (a === 'partyStart') party?.start();
  if (a === 'report') openReport();
  if (a === 'reportCancel') closeReport();
  if (a === 'host') { const n = netName(); if (n) connect().create(n, netSize); }
  if (a === 'join') { const n = netName(); const code = $<HTMLInputElement>('#netCode').value.trim().toUpperCase(); if (!n) return; if (code.length !== 4) { netMsg('Room codes are 4 letters.'); return; } connect().join(code, n); }
  if (a === 'netStart') net?.start();
  if (a === 'invite' && net?.room) {
    const link = `${location.origin}${location.pathname}?room=${net.room.code}`;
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

function startAttract() {
  attract = true; locals = []; ren.labels = []; viewerTeam = -1; speed = 1;
  const seed = newSeed();
  begin(Match.create(seed, lineup(seed, 5, [], ['silver', 'silver']), 'web'), 0);
}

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
  begin(Match.create(seed, slots, 'web'), COUNTDOWN);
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
    ? 'You are the Matriarch: flap to fly (hold to keep flying), action to dive (hold a direction to aim it). Touch kilns to claim them for your Glimmers. Lose 3 wicks and your team loses.'
    : 'You are a Glimmer: grab seeds from pods, deposit at your hearth, ride the beetle to your gate, or stand on moonstones to light them.');
  banner('');
}

// ------------------------------------------------------------------ loop
function frame(now: number) {
  requestAnimationFrame(frame);
  if (!match) return;
  acc += Math.min(now - last, 250); last = now;
  // an online match never stops for a menu: the other players are still playing
  const hold = paused && !isOnline();
  let steps = hold ? 0 : Math.floor(acc / TICK_MS);
  acc -= steps * TICK_MS;
  if (hold) acc = 0;
  if (steps && isOnline() && session().catchUp()) steps++;
  for (let i = 0; i < steps * (attract ? 1 : speed); i++) tick();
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
  const pads = isParty();
  const ev = m.tick((slot) => masks.get(slot) ?? (pads ? padMask(slot) : 0));
  ren.events(ev, m.s);
  if (pads) padFeedback(ev);
  if (!attract) {
    sfx.events(ev, new Set(locals.map((l) => l.slot)), viewerTeam < 0 ? null : m.s.winner === viewerTeam);
    narrate(ev);
    tipsForTick();
  }
  // online, a win only counts once every player's inputs up to it have arrived (no rollback can undo it)
  const over = online ? session().ended : m.s.winner >= 0;
  if (over && !attract && !endPending) {
    endPending = true;
    if (pads) endParty();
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
  const sub = s.tick >= w.tun.moonsetStart ? 'Moonset: deposits count double' : isOnline() ? `Online · room ${net!.room?.code ?? ''}` : isParty() ? `Room ${party!.room?.code ?? ''} · phones can join any time` : settings.mode === 'watch' ? `Watching · speed ×${speed}` : '';
  $('#sub').textContent = s.cTeam >= 0 ? `${TEAM[s.cTeam] === 'dusk' ? 'Dusk' : 'Dawn'} constellation ${Math.ceil((w.tun.stoneHold - s.cT) / 60)}s` : sub;
  document.querySelectorAll<HTMLElement>('#hud .side').forEach((el) => {
    const t = Number(el.dataset.team);
    el.querySelector('.wicks')!.innerHTML = Array.from({ length: w.tun.wicks }, (_, i) => `<img class="h-[1.95cqw] w-[1.3cqw]" src="ui/${i < s.wicks[t] ? 'wick_lit' : 'wick_out'}.svg" alt="">`).join('');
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
    $('#debug').textContent = `tick ${s.tick} hash ${hashState(s)}\n` + (ns ? `net: confirmed ${ns.confirmed} · rollbacks ${ns.rollbacks} (max ${ns.maxDepth}) · stalls ${ns.stalls} · ahead ${ns.advantage}\n` : '') + m.bots.map((b, i) => `${i} ${TEAM[s.players[i].team]} ${s.players[i].form} ${b ? `${b.p.id}: ${b.intent}` : 'HUMAN'}`).join('\n');
  }
}

let bannerTimer = 0;
function banner(text: string, ms = 0, small = '') {
  const b = $('#banner');
  b.innerHTML = text ? `${text}${small ? `<small class="block font-display text-[clamp(13px,1.6cqw,28px)] font-semibold opacity-90">${small}</small>` : ''}` : '';
  b.classList.toggle('opacity-100', !!text);
  clearTimeout(bannerTimer);
  if (ms) bannerTimer = window.setTimeout(() => b.classList.remove('opacity-100'), ms);
}
function toast(text: string, team = -1) {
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
function tipsForTick() {
  const m = match!; const s = m.s;
  for (const l of locals) {
    const p = s.players[l.slot]; if (!p.alive) continue;
    const onStone = s.stones.some((st) => st.progTeam === p.team && st.prog > 0 && Math.abs(st.x - p.x) < 40 * 256 && Math.abs(st.y - p.y) < 30 * 256);
    if (onStone) tip('stone', 'Lighting a moonstone: stay on it for 4 seconds. Light all three and hold them for 10 seconds to win (constellation).');
    if (p.carrying) tip('seed', 'Got a seed! Bring it to your hearth (16 fills it and wins), or hold Up at a kiln your Matriarch claimed to become a warrior.');
  }
}
const NAME = ['Dusk', 'Dawn'];
const KILN = { lance: 'Lance kiln', flare: 'Flare kiln', gossamer: 'Gossamer kiln' };
function narrate(ev: Ev[]) {
  const s = match!.s;
  const you = (slot: number) => locals.some((l) => l.slot === slot);
  for (const e of ev) {
    const team = (slot: number) => s.players[slot].team;
    switch (e.e) {
      case 'kiln_claimed': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} claimed the ${KILN[s.kilns[e.kiln as number].type]}`, e.team === 'dusk' ? 0 : 1); break;
      case 'whiff': if (you(e.slot as number)) tip('whiff', 'Missed dive: you are open for a moment, and any dive from the rival Matriarch lands. Land your dives or keep your distance.'); break;
      case 'stone_lit': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} lit a moonstone`, e.team === 'dusk' ? 0 : 1); break;
      case 'wick_lost': toast(`${e.team === 'dusk' ? 'Dusk' : 'Dawn'} Matriarch snuffed: ${e.left} wick${e.left === 1 ? '' : 's'} left`, e.team === 'dusk' ? 0 : 1); break;
      case 'beetle_mount': toast(`${NAME[team(e.slot as number)]} rides the beetle${you(e.slot as number) ? ' (you)' : ''}`, team(e.slot as number)); break;
      case 'transform': if (you(e.slot as number)) {
        if (e.form === 'gossamer') tip('gossamer', 'Gossamer: you run faster and still carry seeds. Take a seed to a Lance or Flare kiln to add a weapon and keep the speed.');
        else if (e.swift && tipsShown.has('ember')) tip('swift-ember', 'Swift Ember: weapon and speed stacked.');
        else tip('ember', `${e.form === 'lance' ? 'Lance' : 'Flare'} Ember: you fly and fight, but armed fireflies can't carry seeds, ride the beetle or light moonstones.${e.swift ? ' You kept your speed.' : ' Hold Up at your Gossamer kiln to add speed, no seed needed.'} Taken out, you start over as a Glimmer.`);
      } break;
      case 'kill': if (you(e.victim as number)) toast(`You were taken out by ${e.cause}`); break;
      case 'moonset': banner('Moonset', 2200, 'Deposits count double, the beetle hurries'); break;
      case 'report': if (you(e.slot as number)) toast(`Report marked at ${Math.floor(s.tick / 3600)}:${String(Math.floor(s.tick / 60) % 60).padStart(2, '0')} in the match log.`); break;
    }
  }
}

function showEnd() {
  const m = match!; const s = m.s;
  endShown = true;
  const win = s.winner as Team;
  const how: Record<string, string> = { snuff: 'snuffed the rival Matriarch', harvest: 'filled their hearth', procession: 'rode the beetle home', constellation: 'held every moonstone' };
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
  $('#endNote').textContent = isOnline() || party ? 'Rematch takes everyone back to the room.' : '';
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
  if (isOnline()) net!.report(note);          // the relay saves its canonical log right away
  if (settings.share) void uploadLog(httpBase(), m.ndjson());
  if (!isOnline()) toast(settings.share ? 'Thanks: report sent with the match log.' : 'Thanks: report saved in the match log (copy it from the pause menu).');
}

// ------------------------------------------------------------------ online lobby
function netMsg(text: string) { $('#netMsg').textContent = text; }
function netName(): string {
  const v = $<HTMLInputElement>('#netName').value.trim().slice(0, 16);
  if (!v) { netMsg('Pick a name first.'); $<HTMLInputElement>('#netName').focus(); return ''; }
  store.set('name', v); return v;
}

function bindLobby() {
  const url = $<HTMLInputElement>('#netUrl');
  url.value = relayUrl();
  url.addEventListener('change', () => { store.set('relay', url.value.trim() === DEFAULT_RELAY ? '' : url.value.trim()); });
  $<HTMLInputElement>('#netName').value = store.get('name', '');
  const code = new URLSearchParams(location.search).get('room');
  if (code) { $<HTMLInputElement>('#netCode').value = code.toUpperCase().slice(0, 4); settings.mode = 'online'; }
  document.querySelectorAll<HTMLElement>('[data-net]').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b || b.disabled) return;
    const v = Number(b.dataset.v);
    if (seg.dataset.net === 'size') { netSize = v; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }
    else net?.size(v);
  }));
  $('#slots').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-slot]'); if (b) net?.claim(Number(b.dataset.slot)); });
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
  net?.close();
  const c = new NetClient(url);
  net = c;
  netMsg('Connecting…');
  c.onRoom = (r) => {
    if (net !== c) return;
    // a TV room code typed into the online lobby: that room wants controllers, which live on pad.html
    if (r.party) { c.close(); net = null; location.href = `pad.html?room=${r.code}${store.get('relay', '') ? `&relay=${encodeURIComponent(relayUrl())}` : ''}`; return; }
    netMsg(''); if (!isOnline() || session().ended) renderRoom();
  };
  c.onStart = (s, mine) => {
    if (net !== c) return;
    attract = false; endShown = false; paused = false; speed = 1;
    $('#lobby').hidden = true; $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true; $('#hud').hidden = false;
    locals = mine.map((slot) => ({ slot, devs: ['kbAny', 'pad0', 'touch'] as Device[] }));
    viewerTeam = mine.length ? s.header.slots[mine[0]].team : -1;
    begin(s, COUNTDOWN);
  };
  c.onError = (msg) => { if (net !== c) return; netMsg(msg); if (isOnline()) toast(msg); };
  c.onClose = () => { if (net !== c) return; if (isOnline() && !session().ended) toast('Lost the connection to the relay.'); else netMsg('Disconnected from the relay.'); };
  c.onDrop = (_slot, name) => toast(`${name} left the match. Their firefly stands still.`);
  c.onDesync = (tick) => toast(`Desync at tick ${tick}: saved on the relay for debugging.`);
  c.onSaved = (what) => { if (what === 'report') toast('The relay saved your report.'); };
  return c;
}

function renderRoom() {
  const r = net?.room;
  $('#lobbyJoin').hidden = !!r; $('#lobbyRoom').hidden = !r;
  if (!r) return;
  $('#roomCode').textContent = r.code;
  const roleName = (role: string) => role === 'matriarch' ? 'Matriarch' : 'Glimmer';
  const col = (team: number) => r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.team === team).map(({ sl, i }) =>
    `<button type="button" data-slot="${i}" class="flex min-h-11 items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-left text-sm cursor-pointer ${sl.mine ? 'border-seed bg-seed/15 text-ink' : sl.owner ? 'border-white/15 bg-deep text-ink cursor-default' : 'border-dashed border-white/20 bg-transparent text-mute hover:bg-white/5'}" ${sl.owner && !sl.mine ? 'disabled' : ''}>
      <span class="font-bold" style="color:${COLORS[team]}">${roleName(sl.role)}</span><span class="truncate">${sl.owner ? esc(sl.owner) + (sl.mine ? ' (you)' : '') : 'Bot · take slot'}</span></button>`).join('');
  $('#slots').innerHTML = `<div class="flex flex-col gap-2"><b class="font-display text-dusk">Dusk</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">Dawn</b>${col(1)}</div>`;
  $('#roomPlayers').textContent = `In the room: ${r.players.join(', ')}`;
  document.querySelectorAll<HTMLButtonElement>('[data-net=roomSize] button').forEach((b) => { b.disabled = !r.host; b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size)); });
  const start = $<HTMLButtonElement>('#netStart');
  start.disabled = !r.host || !r.slots.some((s) => s.owner);
  start.textContent = r.host ? 'Start match' : 'Waiting for the host to start';
}
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ------------------------------------------------------------------ party mode: TV + phones (docs/GDD.md §12)
function partyMsg(text: string) { $('#partyMsg').textContent = text; }

function openParty() {
  $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true; $('#hud').hidden = true; $('#lobby').hidden = true;
  $('#party').hidden = false;
  partyMsg('');
  if (party && !party.closed) { renderParty(); return; }
  const c = new NetClient(relayUrl());
  party = c;
  partyMsg('Connecting to the relay…');
  c.screen(settings.size);
  c.onRoom = (r) => {
    if (party !== c) return;
    partyMsg('');
    if (isParty()) applyClaims(r.slots.map((sl) => sl.owner ?? null)); else renderParty();
  };
  c.onGo = () => { if (party === c) startParty(); };
  c.onPad = (slot, b) => { padHeld.set(slot, b); padTap.set(slot, (padTap.get(slot) ?? 0) | b); };
  c.onError = (msg) => { if (party !== c) return; partyMsg(msg); if (isParty()) toast(msg); };
  c.onClose = () => { if (party !== c) return; partyMsg(`Can't reach the relay at ${relayUrl()}. Start it with npm run relay.`); if (isParty()) toast('Lost the relay: phones are disconnected.'); };
}

function closeParty() { party?.close(); party = null; partyLive = false; }

function padUrl(code: string, lan?: string): string {
  const u = new URL('pad.html', location.href);
  u.search = '';
  u.hash = '';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (local && lan) u.hostname = lan;
  u.searchParams.set('room', code);
  const relay = store.get<string>('relay', '');
  if (relay) { const r = new URL(relay); if (['localhost', '127.0.0.1'].includes(r.hostname) && lan) r.hostname = lan; u.searchParams.set('relay', r.toString()); }
  return u.toString();
}

function renderParty() {
  const r = party?.room; if (!r) return;
  const url = padUrl(r.code, r.lan);
  if ($('#partyQr').dataset.url !== url) { $('#partyQr').innerHTML = renderSVG(url, { border: 1 }); $('#partyQr').dataset.url = url; $('#partyQr').querySelector('svg')?.setAttribute('class', 'size-full'); }
  $('#partyUrl').textContent = url.replace(/^https?:\/\//, '');
  $('#partyCode').textContent = r.code;
  const roleName = (role: string) => role === 'matriarch' ? 'Matriarch' : 'Glimmer';
  const col = (team: number) => r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.team === team).map(({ sl }) =>
    `<div class="flex min-h-12 items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-base ${sl.owner ? 'border-white/25 bg-deep text-ink' : 'border-dashed border-white/15 text-mute'}">
      <span class="shrink-0 font-bold" style="color:${COLORS[team]}">${roleName(sl.role)}</span><span class="min-w-0 truncate font-display text-lg">${sl.owner ? esc(sl.owner) : 'Bot'}</span></div>`).join('');
  $('#partySlots').innerHTML = `<div class="flex flex-col gap-2"><b class="font-display text-dusk">Dusk</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">Dawn</b>${col(1)}</div>`;
  const seated = new Set(r.slots.map((s) => s.owner).filter(Boolean));
  const waiting = r.players.filter((n) => !seated.has(n));
  $('#partyWaiting').textContent = !r.players.length ? 'No phones yet.' : waiting.length ? `Picking a slot: ${waiting.join(', ')}` : `${r.players.length} phone${r.players.length === 1 ? '' : 's'} ready.`;
  document.querySelectorAll<HTMLButtonElement>('[data-party=size] button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size)));
  const start = $<HTMLButtonElement>('#partyStart');
  start.disabled = !r.slots.some((s) => s.owner);
  start.textContent = start.disabled ? 'Waiting for a phone to take a slot' : 'Start match (or press Start on a phone)';
  if (['localhost', '127.0.0.1'].includes(location.hostname) && !r.lan) partyMsg('This relay could not find a local network address, so phones may not reach this page.');
}

function startParty() {
  const r = party?.room; if (!r) return;
  attract = false; endShown = false; paused = false; speed = 1; partyLive = true;
  padHeld.clear(); padTap.clear(); padSent.clear(); padBuzz.clear();
  $('#party').hidden = true; $('#menu').hidden = true; $('#end').hidden = true; $('#pause').hidden = true; $('#hud').hidden = false;
  const seed = newSeed();
  // every slot starts from the normal line-up, so a slot a phone leaves goes back to the bot it would have had
  const slots: SlotSpec[] = lineup(seed, r.size, [], [settings.tier, settings.tier]);
  r.slots.forEach((sl, i) => { if (sl.owner && slots[i]) slots[i] = { ...slots[i], kind: 'human', device: 'pad' }; });
  locals = []; viewerTeam = -1;
  const m = Match.create(seed, slots, 'web-party');
  begin(m, COUNTDOWN);
  ren.labels = r.slots.map((sl) => sl.owner ?? null);
}

/** phones joined, left or swapped slots mid-match: hand each slot to its phone or back to its bot */
function applyClaims(owners: (string | null)[]) {
  const m = match as Match;
  owners.forEach((o, i) => {
    if (i >= m.header.slots.length) return;
    if ((ren.labels[i] ?? null) === o) return;
    padHeld.delete(i); padTap.delete(i); padSent.delete(i);
    m.setHuman(i, !!o, o ?? undefined);
    if (o) toast(`${o} took over the ${NAME[m.s.players[i].team]} ${m.s.players[i].role === 'matriarch' ? 'Matriarch' : 'Glimmer'}`, m.s.players[i].team);
    else if (ren.labels[i]) toast(`${ren.labels[i]} left: a bot takes over`, m.s.players[i].team);
  });
  ren.labels = owners.slice(0, m.header.slots.length);
}

/** held buttons plus anything tapped since the last tick, so a quick tap is never lost */
function padMask(slot: number): number {
  const b = (padHeld.get(slot) ?? 0) | (padTap.get(slot) ?? 0);
  padTap.set(slot, 0);
  return b;
}

/** tell each phone what its firefly is doing, and buzz it on the moments that matter */
function padFeedback(ev: Ev[]) {
  const s = match!.s;
  const buzz = (slot: number, ms: number) => { if (ren.labels[slot]) padBuzz.set(slot, Math.max(padBuzz.get(slot) ?? 0, ms)); };
  for (const e of ev) {
    if (e.e === 'kill') { buzz(e.victim as number, 300); buzz(e.by as number, 60); }
    else if (e.e === 'deposit' || e.e === 'transform' || e.e === 'beetle_mount') buzz(e.slot as number, 50);
  }
  ren.labels.forEach((name, i) => {
    if (!name) return;
    const p = s.players[i];
    const d: PadView = { team: p.team, form: p.form, alive: p.alive, carrying: !!p.carrying, riding: !!p.riding };
    const key = JSON.stringify(d), b = padBuzz.get(i);
    if (key === padSent.get(i) && !b) return;
    padSent.set(i, key); padBuzz.delete(i);
    party!.fb(i, d, b);
  });
}

/** the match on this screen is over: phones go back to picking slots */
function endParty() { if (partyLive) { partyLive = false; party?.over(); } }

function bindParty() {
  $('[data-party=size]').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    settings.size = Number(b.dataset.v); store.set('settings', settings); party?.size(settings.size);
  });
}

// ------------------------------------------------------------------ agent hooks (AGENTS.md §5)
Object.assign(window, {
  lanternfall: {
    get match() { return match; },
    ascii: () => match && observeAscii(match.s, match.w),
    hash: () => match && hashState(match.s),
    log: () => match?.ndjson(),
    get net() { return net; },
    get party() { return party; },
    pause: () => { paused = true; }, resume: () => { paused = false; },
    step: (n = 1) => { for (let i = 0; i < n; i++) tick(); ren.draw(match!.s, 1, viewerTeam); return match!.s.tick; },
    savedLogs: () => store.get<string[]>('logs', []),
  },
});

boot().catch((e) => { $('#loadMsg').textContent = `Failed to load: ${e instanceof Error ? e.message : String(e)}`; console.error(e); });
