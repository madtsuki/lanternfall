/// <reference types="vite/client" />
// Phone controller for party mode (docs/GDD.md §12). The match runs on the big screen; this page only sends the
// buttons held right now (an InputMask, the same bits a keyboard makes) and shows what the player's firefly is doing.
import '../client/style.css';
import { NetClient } from '../net/online';
import { B } from '../sim/bits';
import type { PadView } from '../net/protocol';
import { isHandheld } from '../client/device';
import { BUILD_LABEL, GIT_COMMIT } from '../version';
import { haptic } from './haptics';
import { attachAttackStick } from './aim-drag';

for (const el of document.querySelectorAll<HTMLElement>('.build-label')) { el.textContent = `v${BUILD_LABEL}`; el.title = `commit ${GIT_COMMIT}`; }

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const qs = new URLSearchParams(location.search);
const RELAY = qs.get('relay') || (import.meta.env.VITE_RELAY_URL as string | undefined) || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname || 'localhost'}:8787/ws`;
const COLORS = ['var(--color-dusk)', 'var(--color-dawn)'];
const TEAM = ['dusk', 'dawn'];
const store = {
  get: (k: string) => { try { return localStorage.getItem('lanternfall.' + k) ?? ''; } catch { return ''; } },
  set: (k: string, v: string) => { try { localStorage.setItem('lanternfall.' + k, v); } catch { /* private mode */ } },
};

let net: NetClient | null = null;
let view: PadView | null = null;
let mySlot = -1;
let playing = false;
let wantsLobby = false; // "Change slot" pressed mid-match

function show(id: 'desktop' | 'join' | 'lobby' | 'pad' | 'gone') {
  for (const s of ['desktop', 'join', 'lobby', 'pad', 'gone']) $('#' + s).hidden = s !== id;
}

// ------------------------------------------------------------------ join
$<HTMLInputElement>('#name').value = (() => { try { return String(JSON.parse(store.get('name') || '""')); } catch { return ''; } })(); // the game stores it as JSON
$<HTMLInputElement>('#code').value = (qs.get('room') ?? '').toUpperCase().slice(0, 4);
$('#joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('#name').value.trim().slice(0, 16);
  const code = $<HTMLInputElement>('#code').value.trim().toUpperCase();
  if (!name) { $('#joinMsg').textContent = 'Pick a name first.'; return; }
  if (code.length !== 4) { $('#joinMsg').textContent = 'Room codes are 4 letters (on the big screen).'; return; }
  store.set('name', JSON.stringify(name));
  goFullscreen();
  connect(code, name);
});
if (qs.get('room') && $<HTMLInputElement>('#name').value) $<HTMLInputElement>('#code').blur();

function connect(code: string, name: string) {
  net?.close();
  const c = new NetClient(RELAY);
  net = c;
  $('#joinMsg').textContent = 'Connecting…';
  // attach to the screen whose code was scanned (?d=), or the room's host screen
  c.join(code, name, 'phone', Number(qs.get('d')) || undefined);
  c.onRoom = (r) => {
    if (net !== c) return;
    mySlot = r.slots.findIndex((s) => s.mine);
    if (!r.playing || mySlot < 0) wantsLobby = false;
    if (playing && !r.playing) view = null; // match over
    playing = !!r.playing;
    $('#me').textContent = name;
    $('#room').textContent = r.code;
    $('#screen').textContent = r.displays.find((d) => d.id === r.me.display)?.label ?? '';
    renderLobby();
    sync();
  };
  c.onFb = (d, buzz) => {
    if (net !== c) return;
    view = d;
    if (buzz) haptic(buzz);
    renderPad();
  };
  c.onError = (msg) => {
    if (net !== c) return;
    if (!c.room) { $('#joinMsg').textContent = msg; return; }
    if (msg.includes('room closed')) { gone(msg); return; }
    $('#lobbyMsg').textContent = msg;
  };
  c.onClose = () => { if (net === c) gone(c.room ? 'Lost the connection to the big screen.' : `Can't reach the relay at ${RELAY}.`); };
}

function gone(msg: string) {
  net?.close(); net = null; playing = false; mySlot = -1; setMask(0);
  $('#goneMsg').textContent = msg;
  show('gone');
}
$('#rejoin').addEventListener('click', () => { $('#joinMsg').textContent = ''; show('join'); });

/** which screen: controller while my slot is in a running match, otherwise the slot picker */
function sync() {
  if (!net?.room) { show('join'); return; }
  if (playing && mySlot >= 0 && !wantsLobby) { show('pad'); renderPad(); lockLandscape(); }
  else { show('lobby'); setMask(0); }
}

// ------------------------------------------------------------------ lobby
function renderLobby() {
  const r = net?.room; if (!r) return;
  const role = (x: string) => x === 'matriarch' ? 'Matriarch' : 'Glimmer';
  const col = (team: number) => r.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.team === team).map(({ sl, i }) =>
    `<button type="button" data-slot="${i}" ${sl.owner && !sl.mine ? 'disabled' : ''} class="flex min-h-14 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left ${sl.mine ? 'border-seed bg-seed/15' : sl.owner ? 'border-white/10 bg-deep opacity-60' : 'border-dashed border-white/25 active:bg-white/10'}">
      <span class="text-sm font-bold" style="color:${COLORS[team]}">${role(sl.role)}</span><span class="w-full truncate">${sl.owner ? esc(sl.owner) + (sl.mine ? ' (you)' : '') : playing ? 'Bot · tap to take over' : 'Bot · tap to play'}</span></button>`).join('');
  $('#slots').innerHTML = `<div class="flex flex-col gap-2"><b class="font-display text-dusk">Dusk</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">Dawn</b>${col(1)}</div>`;
  $('#lobbyHint').textContent = playing ? 'A match is on. Tap a bot to take it over, right now.' : 'Tap a slot to play it. Bots play the rest.';
  $('#sizeRow').hidden = playing;
  $('#size').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size)));
  const start = $<HTMLButtonElement>('#start');
  start.hidden = playing && mySlot < 0;
  start.disabled = !playing && mySlot < 0;
  start.textContent = playing ? 'Back to my controller' : mySlot < 0 ? 'Take a slot to start' : 'Start match';
}
$('#slots').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-slot]');
  if (!b || b.disabled || !net) return;
  const i = Number(b.dataset.slot);
  if (playing && i !== mySlot) wantsLobby = false; // taking over: straight to the controller
  net.claim(i);
});
$('#size').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b) net?.size(Number(b.dataset.v)); });
$('#start').addEventListener('click', () => {
  goFullscreen();
  if (playing) { wantsLobby = false; sync(); } else net?.start();
});

// ------------------------------------------------------------------ controller
const FORM: Record<string, [string, string, string]> = { // name, jump label, action label
  matriarch: ['Matriarch', 'Flap', 'Dive'],
  glimmer: ['Glimmer', 'Jump', 'Act'],
  gossamer: ['Gossamer', 'Jump', 'Act'],
  lance: ['Lance Ember', 'Fly', 'Strike'],
  flare: ['Flare Ember', 'Fly', 'Shoot'],
};
function renderPad() {
  const r = net?.room; if (!r || mySlot < 0) return;
  const sl = r.slots[mySlot];
  const team = view?.team ?? sl.team;
  const [form, jump, action] = FORM[view?.form ?? sl.role] ?? FORM.glimmer;
  $('#who').innerHTML = `<span style="color:${COLORS[team]}">${team === 0 ? 'Dusk' : 'Dawn'} ${form}</span> · ${esc($('#me').textContent ?? '')}`;
  $<HTMLImageElement>('#crest').src = `ui/crest_${TEAM[team]}.svg`;
  $('#status').textContent = !view ? 'Get ready…' : !view.alive ? 'Taken out: back in a moment' : view.riding ? 'Riding the beetle to your gate' : view.call === 'coming' ? 'Your Matriarch is on her way' : view.call === 'busy' ? 'Your Matriarch is busy right now' : view.carrying ? 'Carrying a seed: bring it to your hearth' : 'Look for your name on the big screen';
  $('#ping').hidden = (view?.form ?? sl.role) === 'matriarch';
  $('#padBg').style.background = `radial-gradient(120% 90% at 50% 120%, color-mix(in oklab, ${COLORS[team]} ${view && !view.alive ? 8 : 28}%, transparent), #03070c 70%)`;
  $('#jump').textContent = jump;
  $('#actLabel').textContent = action;
  $('#actHint').textContent = aimable() ? 'Touch anywhere here: push to attack that way, tap to attack ahead' : 'Touch anywhere here to act';
}
$('#slotsBtn').addEventListener('click', () => { wantsLobby = true; sync(); });

// buttons held right now, sent on every change; the screen also counts taps shorter than a tick
let mask = 0, stick = 0, btns = 0, attack = 0;
function setMask(m: number) { if (m === mask) return; mask = m; net?.pad(m); }
const update = () => setMask(stick | btns | attack);

const held = new Map<number, number>(); // pointer id -> button bit
for (const [id, bit] of [['#jump', B.JUMP], ['#ping', B.PING]] as const) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); el.setPointerCapture(e.pointerId); held.set(e.pointerId, bit); el.dataset.on = '';
    btns = [...held.values()].reduce((a, b) => a | b, 0); update();
    haptic(8);
  });
  const up = (e: PointerEvent) => {
    if (!held.delete(e.pointerId)) return;
    btns = [...held.values()].reduce((a, b) => a | b, 0);
    if (![...held.values()].includes(bit)) delete el.dataset.on;
    update();
  };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
}

// attack stick: touch anywhere on the right, push to attack that way at once (again whenever ready while held), tap to
// attack ahead; the big screen shows the arrow while it is pushed
const aimable = () => ['matriarch', 'lance', 'flare'].includes(view?.form ?? net?.room?.slots[mySlot]?.role ?? '');
const ARROW_DEG: Record<number, number> = { [B.AR]: 0, [B.AR | B.AD]: 45, [B.AD]: 90, [B.AL | B.AD]: 135, [B.AL]: 180, [B.AL | B.AU]: 225, [B.AU]: 270, [B.AR | B.AU]: 315 };
const atkZone = $('#atkZone'), atkBase = $('#atkBase');
function parkAttack() { if (atkZone.dataset.on !== undefined) return; /* never yank it from under a thumb (a phone resizes as its bars come and go) */ const z = atkZone.getBoundingClientRect(); atkBase.style.left = `${z.width * 0.36}px`; atkBase.style.top = `${z.height * 0.55}px`; atkBase.style.opacity = ''; }
attachAttackStick(atkZone, {
  onMask: (m) => { attack = m; update(); },
  aimable,
  base: atkBase, knob: $('#atkKnob'), park: parkAttack,
  onAim: (a) => {
    const arrow = $('#actArrow'); arrow.hidden = !a;
    if (a) { arrow.style.transform = `rotate(${ARROW_DEG[a]}deg)`; haptic(4); }
  },
  onFire: () => haptic(10),
});
addEventListener('resize', parkAttack);
parkAttack();

// floating joystick: the base appears where the thumb lands; 8 directions, like a d-pad
const zone = $('#stickZone'), base = $('#stickBase'), knob = $('#stickKnob');
let stickId = -1, ox = 0, oy = 0;
const R = 56;
function parkStick() { const z = zone.getBoundingClientRect(); base.style.left = `${Math.max(100, z.width * 0.32)}px`; base.style.top = `${z.height * 0.62}px`; knob.style.transform = ''; base.style.opacity = '0.45'; }
zone.addEventListener('pointerdown', (e) => {
  if (stickId >= 0) return;
  e.preventDefault(); zone.setPointerCapture(e.pointerId); stickId = e.pointerId;
  const z = zone.getBoundingClientRect(); ox = e.clientX - z.left; oy = e.clientY - z.top;
  base.style.left = `${ox}px`; base.style.top = `${oy}px`; base.style.opacity = '1';
  $('#stickHint').hidden = true;
});
zone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickId) return;
  const z = zone.getBoundingClientRect();
  let dx = e.clientX - z.left - ox, dy = e.clientY - z.top - oy;
  const d = Math.hypot(dx, dy);
  // a thumb that drags past the rim pulls the base along, so it never runs out of travel
  if (d > R * 1.6) { const k = (d - R * 1.6) / d; ox += dx * k; oy += dy * k; base.style.left = `${ox}px`; base.style.top = `${oy}px`; dx -= dx * k; dy -= dy * k; }
  const kd = Math.min(R, Math.hypot(dx, dy)), a = Math.atan2(dy, dx);
  knob.style.transform = `translate(calc(-50% + ${Math.cos(a) * kd}px), calc(-50% + ${Math.sin(a) * kd}px))`;
  let m = 0;
  const ax = Math.abs(dx), ay = Math.abs(dy), dead = R * 0.3;
  if (ax > dead && ax > ay * 0.45) m |= dx < 0 ? B.L : B.R;
  if (ay > dead && ay > ax * 0.45) m |= dy < 0 ? B.U : B.D;
  if (m !== stick) { stick = m; update(); if (m) haptic(4); }
});
const stickUp = (e: PointerEvent) => { if (e.pointerId !== stickId) return; stickId = -1; stick = 0; update(); parkStick(); };
zone.addEventListener('pointerup', stickUp); zone.addEventListener('pointercancel', stickUp);
addEventListener('resize', parkStick);
parkStick();

// ------------------------------------------------------------------ phone niceties
function goFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).then(lockLandscape, () => {});
}
function lockLandscape() {
  const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
  o.lock?.('landscape').catch(() => {}); // Android in fullscreen; iPhones can't lock, so the page asks instead
  void keepAwake();
}
let wake: { release(): Promise<void> } | null = null;
async function keepAwake() {
  const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
  if (wake || !nav.wakeLock) return;
  try { wake = await nav.wakeLock.request('screen'); } catch { /* needs https; harmless without */ }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { wake = null; setMask(0); } else if (playing) void keepAwake(); });
addEventListener('contextmenu', (e) => e.preventDefault());

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// the controller is a phone thing; a computer that lands here (a pasted link, say) is sent to the game
$('#anyway').addEventListener('click', () => show('join'));
show(isHandheld() || qs.has('anyway') ? 'join' : 'desktop');
