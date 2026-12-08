/// <reference types="vite/client" />
// Phone controller for party mode (docs/GDD.md §12). The match runs on the big screen; this page only sends the
// buttons held right now (an InputMask, the same bits a keyboard makes) and shows what the player's firefly is doing.
import '../client/style.css';
import { NetClient } from '../net/online';
import { PadLink, p2pSupported, retryDelay, PAD_RESEND_MS, type PadMsg, type Sig } from '../net/p2p';
import { PHONE_GRACE_MS } from '../net/protocol';
import { B } from '../sim/bits';
import type { PadView } from '../net/protocol';
import { isHandheld } from '../client/device';
import { BUILD_LABEL, GIT_COMMIT } from '../version';
import { haptic } from './haptics';
import { attachAttackStick } from './aim-drag';
import { WEARABLES, SEASONAL, resolveHat, wearable } from '../client/cosmetics';

for (const el of document.querySelectorAll<HTMLElement>('.build-label')) {
  el.textContent = `v${BUILD_LABEL}`;
  el.title = `commit ${GIT_COMMIT}`;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const qs = new URLSearchParams(location.search);
const DEFAULT_RELAY =
  (import.meta.env.VITE_RELAY_URL as string | undefined) ||
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname || 'localhost'}:8787/ws`;
/** the relay a scanned link names. One on this page's host (or the build's own relay) is used as is; any other host is
 *  only used after the player says yes (a crafted link must not quietly send a name and a resume key elsewhere). */
const LINK_RELAY = (() => {
  const raw = qs.get('relay');
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    const known = [
      location.hostname,
      (() => {
        try {
          return new URL(DEFAULT_RELAY).hostname;
        } catch {
          return '';
        }
      })(),
    ];
    return { url: u.toString(), host: u.host, foreign: !known.includes(u.hostname) };
  } catch {
    return null;
  }
})();
let relayAllowed = false;
const relayFor = () => (LINK_RELAY && (!LINK_RELAY.foreign || relayAllowed) ? LINK_RELAY.url : DEFAULT_RELAY);
const COLORS = ['var(--color-dusk)', 'var(--color-dawn)'];
const TEAM = ['dusk', 'dawn'];
const TEAM_NAME = ['Dusk', 'Dawn'];
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem('lanternfall.' + k) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem('lanternfall.' + k, v);
    } catch {
      /* private mode */
    }
  },
};

/** this device's pseudonymous player id: the same one the game page uses (it stores it as JSON), made here if missing */
function playerId(): string {
  let v = '';
  try {
    v = String(JSON.parse(store.get('pid') || '""'));
  } catch {
    /* not ours */
  }
  if (!/^p[0-9a-f]{16}$/.test(v)) {
    v =
      'p' +
      Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    store.set('pid', JSON.stringify(v));
  }
  return v;
}
let net: NetClient | null = null;
let view: PadView | null = null;
let mySlot = -1;
let playing = false;
let wantsLobby = false; // "Room" pressed mid-match
let played = false; // a match has finished in this room: Start becomes Rematch
let lastWon = -1; // who won the last match (-1: none yet)
let rematchWanted = false; // Rematch pressed before the relay closed the last match: start as soon as it has
// direct WebRTC link to the screen (src/net/p2p.ts); the relay carries the buttons until it opens, and again if it drops
let link: PadLink | null = null;
let linkTo = 0; // the screen it goes to
let linkTries = 0; // failed attempts in a row: the next waits retryDelay(linkTries)
let linkGen = 0;
let linkRetry: ReturnType<typeof setTimeout> | undefined;
// a dropped relay connection is retried for PHONE_GRACE_MS with the same key: the relay keeps the slot meanwhile,
// and the direct link (which doesn't need the relay once open) keeps carrying the buttons
let key = '';
let lostAt = 0; // when the relay connection dropped (0: connected)
let lostTries = 0;
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); // randomUUID needs https

function show(id: 'desktop' | 'join' | 'lobby' | 'pad' | 'gone') {
  for (const s of ['desktop', 'join', 'lobby', 'pad', 'gone']) $('#' + s).hidden = s !== id;
}

// ------------------------------------------------------------------ join
$<HTMLInputElement>('#name').value =
  (() => {
    try {
      return String(JSON.parse(store.get('name') || '""'));
    } catch {
      return '';
    }
  })() || friendlyName(); // the game stores it as JSON
/** a first-timer's name, so scanning and tapping Join is all it takes (they can change it) */
function friendlyName(): string {
  const a = ['Brave', 'Sleepy', 'Swift', 'Lucky', 'Sunny', 'Mossy', 'Glowy', 'Tiny', 'Bold', 'Merry'],
    b = ['Moth', 'Beetle', 'Firefly', 'Cricket', 'Snail', 'Acorn', 'Fern', 'Toad', 'Wisp', 'Spark'];
  const r = crypto.getRandomValues(new Uint8Array(2));
  return `${a[r[0] % a.length]} ${b[r[1] % b.length]}`;
}
// the scanned link's code, else the last code typed here (a refresh or a link without one brings it back)
$<HTMLInputElement>('#code').value = (qs.get('room') ?? store.get('room')).toUpperCase().slice(0, 4);
$('#joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('#name').value.trim().slice(0, 16);
  const code = $<HTMLInputElement>('#code').value.trim().toUpperCase();
  if (!name) {
    $('#joinMsg').textContent = 'Pick a name first.';
    return;
  }
  if (code.length !== 4) {
    $('#joinMsg').textContent = 'The room code is the 4 letters on the big screen.';
    return;
  }
  if (LINK_RELAY?.foreign && !relayAllowed) {
    relayAllowed = confirm(
      `This link connects to a game server at ${LINK_RELAY.host}, not this site. Only continue if you trust whoever shared it.`,
    );
    if (!relayAllowed) {
      $('#joinMsg').textContent = 'Not connected: the link named another game server.';
      return;
    }
  }
  store.set('name', JSON.stringify(name));
  store.set('room', code);
  // a typed code replaces the link's, so a refresh reopens this room; the link's screen (?d=) belonged to the old one
  if (code !== (qs.get('room') ?? '').toUpperCase()) {
    qs.set('room', code);
    qs.delete('d');
    history.replaceState(null, '', `${location.pathname}?${qs}${location.hash}`);
  }
  goFullscreen();
  connect(code, name);
});
if (qs.get('room') && $<HTMLInputElement>('#name').value) $<HTMLInputElement>('#code').blur();
// scanned from the big screen: the code is known, so the form is just a name (already filled in) and Join
if (qs.get('room')?.length === 4) {
  $('#roomKnown').hidden = false;
  $('#codeRow').hidden = true;
  $('#roomKnownCode').textContent = qs.get('room')!.toUpperCase();
}
$('#roomChange').addEventListener('click', () => {
  $('#roomKnown').hidden = true;
  $('#codeRow').hidden = false;
  $<HTMLInputElement>('#code').focus();
});

function connect(code: string, name: string, resume = false) {
  if (!resume) {
    net?.close();
    key = newKey();
    lostAt = 0;
  }
  const c = new NetClient(relayFor());
  net = c;
  if (!resume) $('#joinMsg').textContent = 'Connecting…';
  // attach to the screen whose code was scanned (?d=), or the room's host screen
  c.join(code, name, 'phone', Number(qs.get('d')) || undefined, key, playerId());
  c.hat(resolveHat(hatChoice()));
  let seatAsked = resume;
  c.onRoom = (r) => {
    if (net !== c) return;
    lostAt = 0;
    lostTries = 0;
    mySlot = r.slots.findIndex((s) => s.mine);
    // two taps from scan to playing: seat this phone in a bot's slot right away (the team with fewer people, a Glimmer
    // first); the room view still lets them pick another
    if (!seatAsked && mySlot < 0) {
      seatAsked = true;
      const people = [0, 1].map((t) => r.slots.filter((x) => x.team === t && x.owner).length);
      const team = people[0] <= people[1] ? 0 : 1;
      const free = r.slots
        .map((sl, i) => ({ sl, i }))
        .filter(({ sl }) => !sl.owner)
        .sort(
          (x, y) =>
            (x.sl.team === team ? 0 : 2) +
            (x.sl.role === 'glimmer' ? 0 : 1) -
            (y.sl.team === team ? 0 : 2) -
            (y.sl.role === 'glimmer' ? 0 : 1),
        )[0];
      if (free) {
        c.claim(free.i);
        wantsLobby = !r.playing;
      }
    }
    if (!r.playing || mySlot < 0) wantsLobby = false;
    if (playing && !r.playing) {
      if (view?.won !== undefined) lastWon = view.won;
      view = null;
      played = true;
    } // match over: back to the room, where any phone can start the rematch
    if (!playing && r.playing) {
      view = null;
      rematchWanted = false;
      wantsLobby = false;
    } // a new match: straight to the controller
    if (rematchWanted && !r.playing) {
      rematchWanted = false;
      c.start();
    }
    playing = !!r.playing;
    $('#me').textContent = name;
    $('#room').textContent = r.code;
    if (r.me.display !== linkTo) {
      dropLink();
      linkTo = r.me.display;
      linkTries = 0;
    }
    ensureLink();
    renderScreen();
    renderLobby();
    sync();
  };
  c.onFb = (d, buzz, note) => {
    if (net === c) feedback(d, buzz, note);
  };
  c.onSig = (_from, d) => {
    if (net === c) link?.receive(d as Sig);
  };
  // only what the relay itself says (`err`) lands here; a socket that fails or drops goes to onClose, which retries
  c.onError = (msg) => {
    if (net !== c) return;
    if (lostAt && !c.room) {
      gone(msg);
      return;
    } // the relay answered the resume with a no: the room closed while this phone was away
    if (!c.room) {
      $('#joinMsg').textContent = msg;
      return;
    }
    if (msg.includes('room closed')) {
      gone(msg);
      return;
    }
    $('#lobbyMsg').textContent = msg;
  };
  c.onClose = () => {
    if (net !== c) return;
    if (c.room || lostAt) {
      reconnect(code, name);
      return;
    }
    gone(
      `Can't reach the game. Check that this phone is on the internet (or the same Wi-Fi as the big screen) and try again.`,
    );
  };
}

/** the relay connection dropped: try again with the same key until the relay would have given the slot back */
function reconnect(code: string, name: string) {
  if (!lostAt) lostAt = Date.now();
  if (Date.now() - lostAt > PHONE_GRACE_MS - 1000) {
    gone('Lost the connection to the big screen.');
    return;
  }
  renderScreen();
  const wait = Math.min(2000, 250 * 2 ** lostTries++);
  setTimeout(() => {
    if (lostAt) connect(code, name, true);
  }, wait);
}

function feedback(d: PadView, buzz?: number, note?: string) {
  view = d;
  if (buzz) haptic(buzz);
  if (note) showNote(note);
  renderPad();
}

/** a tip or message from the big screen for this player: a card across the top of the controller that fades on its own
 *  (longer ones stay longer), so a phone player learns the game the way a keyboard player does from the screen's tips */
let noteTimer: ReturnType<typeof setTimeout> | undefined;
function showNote(text: string) {
  const el = $('#note');
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('note-in');
  void el.offsetWidth;
  el.classList.add('note-in');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(
    () => {
      el.hidden = true;
    },
    Math.min(9000, 2500 + text.length * 45),
  );
}

/** open a direct link to this phone's screen if there is none (the phone offers, the screen answers) */
function ensureLink() {
  const r = net?.room;
  if (link || !p2pSupported() || !r || document.hidden) return;
  clearTimeout(linkRetry);
  linkRetry = undefined;
  // signaling goes through whichever relay connection is current, so a link survives the relay reconnecting
  const l = new PadLink(true, r.ice, ++linkGen, (d) => net?.sig(d));
  link = l;
  l.onOpen = () => {
    if (link !== l) return;
    linkTries = 0;
    l.send({ t: 'p', b: mask, n: seq });
    renderScreen();
  };
  l.onMessage = (m: PadMsg) => {
    if (link === l && m.t === 'fb') feedback(m.d, m.buzz, m.note);
  };
  l.onClose = () => {
    if (link !== l) return;
    link = null;
    renderScreen();
    net?.pad(mask, ++seq); // the relay takes over at once, with what is held now
    linkRetry = setTimeout(ensureLink, retryDelay(linkTries++));
  };
}
function dropLink() {
  clearTimeout(linkRetry);
  linkRetry = undefined;
  const l = link;
  link = null;
  l?.close();
}
// back from a locked screen or a network change: don't wait out the backoff
addEventListener('online', () => {
  linkTries = 0;
  ensureLink();
});
/** "playing on <screen>", and whether the buttons go straight to it */
function renderScreen() {
  const r = net?.room;
  if (!r) return;
  $('#screen').textContent =
    (r.displays.find((d) => d.id === r.me.display)?.label ?? '') +
    (lostAt ? ' · reconnecting…' : link?.open ? ' · direct' : '');
}

function gone(msg: string) {
  lostAt = 0;
  dropLink();
  net?.close();
  net = null;
  playing = false;
  mySlot = -1;
  setMask(0);
  closeReport();
  $('#goneMsg').textContent = msg;
  show('gone');
}
$('#rejoin').addEventListener('click', () => {
  $('#joinMsg').textContent = '';
  show('join');
});

/** which screen: controller while my slot is in a running match, otherwise the slot picker */
function sync() {
  if (!net?.room) {
    show('join');
    return;
  }
  if (playing && mySlot >= 0 && !wantsLobby) {
    show('pad');
    renderPad();
    lockLandscape();
  } else {
    show('lobby');
    setMask(0);
    closeReport();
  }
}

// ------------------------------------------------------------------ lobby
function renderLobby() {
  const r = net?.room;
  if (!r) return;
  const role = (x: string) => (x === 'matriarch' ? 'Matriarch' : 'Glimmer');
  const col = (team: number) =>
    r.slots
      .map((sl, i) => ({ sl, i }))
      .filter(({ sl }) => sl.team === team)
      .map(
        ({ sl, i }) =>
          `<button type="button" data-slot="${i}" ${sl.owner && !sl.mine ? 'disabled' : ''} class="flex min-h-14 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left ${sl.mine ? 'border-seed bg-seed/15' : sl.owner ? 'border-white/10 bg-deep opacity-60' : 'border-dashed border-white/25 active:bg-white/10'}">
      <span class="text-sm font-bold" style="color:${COLORS[team]}">${role(sl.role)}</span><span class="w-full truncate">${sl.owner ? esc(sl.owner) + (sl.mine ? ' (you)' : '') : playing ? 'Bot · tap to take over' : 'Bot · tap to play'}</span></button>`,
      )
      .join('');
  $('#slots').innerHTML =
    `<div class="flex flex-col gap-2"><b class="font-display text-dusk">Dusk</b>${col(0)}</div><div class="flex flex-col gap-2"><b class="font-display text-dawn">Dawn</b>${col(1)}</div>`;
  $('#lobbyHint').textContent = playing
    ? 'A match is on. Tap a bot to take it over, right now.'
    : lastWon >= 0
      ? `${TEAM_NAME[lastWon]} won! Tap Rematch, or change the map, teams or your slot first.`
      : 'Tap a slot to play it. Bots play the rest.';
  // between matches every phone can do what the big screen can: size, map, teams, start (nobody needs to walk to the computer)
  $('#between').hidden = playing;
  $('#size')
    .querySelectorAll('button')
    .forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r.size)));
  $('#map')
    .querySelectorAll('button')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === r.map)));
  const seated = r.slots.filter((x) => x.owner).length;
  document.querySelectorAll<HTMLButtonElement>('[data-arrange]').forEach((b) => {
    b.disabled = !seated;
  });
  const start = $<HTMLButtonElement>('#start');
  start.hidden = playing && mySlot < 0;
  start.disabled = !playing && mySlot < 0;
  start.textContent = playing
    ? 'Back to my controller'
    : mySlot < 0
      ? 'Take a slot to start'
      : played
        ? 'Rematch'
        : 'Start match';
}
$('#slots').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-slot]');
  if (!b || b.disabled || !net) return;
  const i = Number(b.dataset.slot);
  if (playing && i !== mySlot) wantsLobby = false; // taking over: straight to the controller
  net.claim(i);
});
$('#size').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b) net?.size(Number(b.dataset.v));
});
$('#map').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b?.dataset.v) net?.map(b.dataset.v);
});
document
  .querySelectorAll<HTMLButtonElement>('[data-arrange]')
  .forEach((b) => b.addEventListener('click', () => net?.arrange(b.dataset.arrange as 'swap' | 'shuffle')));
$('#start').addEventListener('click', () => {
  goFullscreen();
  if (playing) {
    wantsLobby = false;
    sync();
  } else net?.start();
});

// ------------------------------------------------------------------ wardrobe
// the same hats as the game's wardrobe, saved in the same place (the game's options), so a phone that also plays the
// game wears one hat everywhere. The relay passes it to every screen in the room with this phone's slot.
const readOptions = (): Record<string, unknown> => {
  try {
    return JSON.parse(store.get('options') || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
};
const hatChoice = () => {
  const h = readOptions().hat;
  return typeof h === 'string' ? h : SEASONAL;
};
function renderHats() {
  const choice = hatChoice(),
    today = wearable(resolveHat(SEASONAL))!;
  const now =
    choice === SEASONAL
      ? `Seasonal${today.id === 'none' ? '' : ` · ${today.icon} ${today.name}`}`
      : `${wearable(choice)?.icon ?? ''} ${wearable(choice)?.name ?? 'No hat'}`;
  $('#hatNow').textContent = now;
  const btn = (id: string, icon: string, label: string, sub: string) =>
    `<button type="button" data-hat="${id}" aria-pressed="${choice === id}" class="flex min-h-12 items-center gap-2 rounded-xl border border-white/12 bg-night px-2 py-1 text-left text-sm font-bold leading-tight aria-pressed:border-seed aria-pressed:bg-seed/15"><span class="w-6 shrink-0 text-center text-xl" aria-hidden="true">${icon}</span><span class="min-w-0">${label}<small class="block truncate text-[11px] font-normal text-mute">${sub}</small></span></button>`;
  const groups = [...new Set(WEARABLES.map((w) => w.group))];
  $('#hats').innerHTML =
    `<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">${btn(SEASONAL, '📅', 'Seasonal', today.id === 'none' ? 'Nothing today' : `Today: ${today.name}`)}</div>` +
    groups
      .map(
        (g) =>
          `<b class="text-xs tracking-wider text-mute uppercase">${g}</b><div class="grid grid-cols-2 gap-2 sm:grid-cols-3">${WEARABLES.filter(
            (w) => w.group === g,
          )
            .map((w) => btn(w.id, w.icon, w.name, w.note ?? ''))
            .join('')}</div>`,
      )
      .join('');
}
$('#hats').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-hat]');
  if (!b) return;
  store.set('options', JSON.stringify({ ...readOptions(), hat: b.dataset.hat }));
  renderHats();
  haptic(8);
  net?.hat(resolveHat(hatChoice()));
});
renderHats();

// ------------------------------------------------------------------ controller
const FORM: Record<string, [string, string, string]> = {
  // name, jump label, action label
  matriarch: ['Matriarch', 'Flap', 'Dive'],
  glimmer: ['Glimmer', 'Jump', 'Act'],
  gossamer: ['Gossamer', 'Jump', 'Act'],
  lance: ['Lance Ember', 'Fly', 'Strike'],
  flare: ['Flare Ember', 'Fly', 'Shoot'],
};
function renderPad() {
  const r = net?.room;
  if (!r || mySlot < 0) return;
  const sl = r.slots[mySlot];
  const team = view?.team ?? sl.team;
  const [form, jump, action] = FORM[view?.form ?? sl.role] ?? FORM.glimmer;
  $('#who').innerHTML =
    `<span style="color:${COLORS[team]}">${team === 0 ? 'Dusk' : 'Dawn'} ${form}</span> · ${esc($('#me').textContent ?? '')}`;
  $<HTMLImageElement>('#crest').src = `ui/crest_${TEAM[team]}.svg`;
  $('#status').textContent = !view
    ? 'Get ready…'
    : !view.alive
      ? 'Taken out: back in a moment'
      : view.riding
        ? 'Riding the beetle to your gate'
        : view.beetle === 'ride'
          ? 'Hold down on the stick to ride the beetle'
          : view.beetle === 'tug'
            ? 'Hold down on the stick to pull the rider off'
            : view.call === 'coming'
              ? 'Your Matriarch is on her way'
              : view.call === 'busy'
                ? 'Your Matriarch is busy right now'
                : view.carrying
                  ? 'Carrying a seed: bring it to your hearth'
                  : 'Look for your name on the big screen';
  // the Matriarch climbs on the stick, so Flap would only take room from the attack stick (and she can't ping herself)
  const queen = (view?.form ?? sl.role) === 'matriarch';
  $('#ping').hidden = queen;
  $('#jump').hidden = queen;
  $('#padBg').style.background =
    `radial-gradient(120% 90% at 50% 120%, color-mix(in oklab, ${COLORS[team]} ${view && !view.alive ? 8 : 28}%, transparent), #03070c 70%)`;
  $('#jump').textContent = jump;
  $('#actLabel').textContent = action;
  const over = view?.won !== undefined;
  $('#over').hidden = !over;
  if (over) {
    const won = view!.won!;
    $('#overTitle').innerHTML =
      `<span style="color:${COLORS[won]}">${TEAM_NAME[won]}</span> wins${won === team ? '! 🎉' : ''}`;
    $<HTMLImageElement>('#overCrest').src = `ui/crest_${TEAM[won]}.svg`;
    $('#overMsg').textContent = rematchWanted ? 'Starting the rematch…' : '';
  }
  $('#actHint').textContent = aimable()
    ? 'Hold here to attack ahead, push to attack that way. Keep holding to keep attacking'
    : 'Touch anywhere here to act';
}
$('#slotsBtn').addEventListener('click', () => {
  wantsLobby = true;
  sync();
});
// Rematch: the relay starts it once it has closed the last match (at once, normally); same slots, map and size
$('#rematch').addEventListener('click', () => {
  if (!net?.room) return;
  rematchWanted = true;
  $('#overMsg').textContent = 'Starting the rematch…';
  net.start(); // starts now if the relay is done with the last match (or it desynced); otherwise onRoom starts it when it is
});
$('#overRoom').addEventListener('click', () => {
  wantsLobby = true;
  sync();
});

// buttons held right now, sent on every change; the screen also counts taps shorter than a tick
let mask = 0,
  stick = 0,
  btns = 0,
  attack = 0,
  seq = 0;
/** each change gets a new number, so the screen can drop a stale one that arrives late (two paths, and the link is unordered) */
function setMask(m: number) {
  if (m === mask) return;
  mask = m;
  seq++;
  sendMask(true);
}
/** over a healthy link only; otherwise through the relay too (the screen keeps whichever copy is newest) */
function sendMask(relay: boolean) {
  const sent = link?.send({ t: 'p', b: mask, n: seq }) ?? false;
  if (relay && !(sent && link!.healthy)) net?.pad(mask, seq);
}
// resend what is held: a lost packet heals, the Wi-Fi radio never dozes off, and the screen can tell this phone is still here
// (it lets go of the buttons of a phone it hasn't heard from in a while). The relay gets it less often, only when the link can't carry it.
let resends = 0;
setInterval(() => {
  if (playing && !document.hidden) sendMask(++resends % 5 === 0);
}, PAD_RESEND_MS);
const update = () => setMask(stick | btns | attack);
// Report a problem (AGENTS.md §6): the moment is the tap on the flag (the relay stamps its tick when the note arrives,
// so a short note keeps it close); the relay writes the marker for this phone's slot and saves the match log
// a native modal <dialog>: the platform traps focus in it, closes it on Esc and keeps the sticks under it inert
const reportDlg = $<HTMLDialogElement>('#reportDlg');
const reportNote = $<HTMLTextAreaElement>('#reportNote');
function closeReport() {
  if (reportDlg.open) reportDlg.close();
}
$('#reportBtn').addEventListener('click', () => {
  if (!playing || mySlot < 0) return;
  stick = 0;
  btns = 0;
  attack = 0;
  held.clear();
  update(); // the dialog covers the sticks: let go of everything
  reportNote.value = '';
  reportDlg.showModal();
  reportNote.focus();
});
$('#reportCancel').addEventListener('click', closeReport);
$('#reportForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (net && playing) {
    net.report(reportNote.value.trim());
    haptic(30);
    showNote('Report sent: this moment is marked in the match log.');
  }
  closeReport();
});

const held = new Map<number, number>(); // pointer id -> button bit
for (const [id, bit] of [
  ['#jump', B.JUMP],
  ['#ping', B.PING],
] as const) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    held.set(e.pointerId, bit);
    el.dataset.on = '';
    btns = [...held.values()].reduce((a, b) => a | b, 0);
    update();
    haptic(8);
  });
  const up = (e: PointerEvent) => {
    if (!held.delete(e.pointerId)) return;
    btns = [...held.values()].reduce((a, b) => a | b, 0);
    if (![...held.values()].includes(bit)) delete el.dataset.on;
    update();
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}

// attack stick: touch anywhere on the right, push to attack that way at once (again whenever ready while held), tap to
// attack ahead; the big screen shows the arrow while it is pushed
const aimable = () =>
  ['matriarch', 'lance', 'flare'].includes(view?.form ?? net?.room?.slots[mySlot]?.role ?? '');
const ARROW_DEG: Record<number, number> = {
  [B.AR]: 0,
  [B.AR | B.AD]: 45,
  [B.AD]: 90,
  [B.AL | B.AD]: 135,
  [B.AL]: 180,
  [B.AL | B.AU]: 225,
  [B.AU]: 270,
  [B.AR | B.AU]: 315,
};
const atkZone = $('#atkZone'),
  atkBase = $('#atkBase');
function parkAttack() {
  if (atkZone.dataset.on !== undefined) return;
  /* never yank it from under a thumb (a phone resizes as its bars come and go) */ const z =
    atkZone.getBoundingClientRect();
  const tall = z.height > z.width * 1.4;
  atkBase.style.left = `${z.width * (tall ? 0.5 : 0.36)}px`;
  atkBase.style.top = `${z.height * (tall ? 0.4 : 0.55)}px`;
  atkBase.style.opacity = '';
}
attachAttackStick(atkZone, {
  onMask: (m) => {
    attack = m;
    update();
  },
  aimable,
  base: atkBase,
  knob: $('#atkKnob'),
  park: parkAttack,
  onAim: (a) => {
    const arrow = $('#actArrow');
    arrow.hidden = !a;
    if (a) {
      arrow.style.transform = `rotate(${ARROW_DEG[a]}deg)`;
      haptic(4);
    }
  },
  // buzz once per press, not on every 84 ms repeat while held (the screen buzzes the attacks that really happen)
  onFire: () => {
    const n = performance.now();
    if (n - lastFire > 300) haptic(10);
    lastFire = n;
  },
});
let lastFire = 0;
addEventListener('resize', parkAttack);
parkAttack();

// floating joystick: the base appears where the thumb lands; 8 directions, like a d-pad
const zone = $('#stickZone'),
  base = $('#stickBase'),
  knob = $('#stickKnob');
let stickId = -1,
  ox = 0,
  oy = 0;
let R = 56; // knob travel: follows the base, which follows the screen
function parkStick() {
  R = Math.max(36, base.offsetWidth * 0.39);
  const z = zone.getBoundingClientRect();
  base.style.left = `${Math.max(100, z.width * 0.32)}px`;
  base.style.top = `${z.height * 0.62}px`;
  knob.style.transform = '';
  base.style.opacity = '0.45';
}
zone.addEventListener('pointerdown', (e) => {
  if (stickId >= 0) return;
  e.preventDefault();
  zone.setPointerCapture(e.pointerId);
  stickId = e.pointerId;
  const z = zone.getBoundingClientRect();
  ox = e.clientX - z.left;
  oy = e.clientY - z.top;
  base.style.left = `${ox}px`;
  base.style.top = `${oy}px`;
  base.style.opacity = '1';
  $('#stickHint').hidden = true;
});
zone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickId) return;
  const z = zone.getBoundingClientRect();
  let dx = e.clientX - z.left - ox,
    dy = e.clientY - z.top - oy;
  const d = Math.hypot(dx, dy);
  // a thumb that drags past the rim pulls the base along, so it never runs out of travel
  if (d > R * 1.6) {
    const k = (d - R * 1.6) / d;
    ox += dx * k;
    oy += dy * k;
    base.style.left = `${ox}px`;
    base.style.top = `${oy}px`;
    dx -= dx * k;
    dy -= dy * k;
  }
  const kd = Math.min(R, Math.hypot(dx, dy)),
    a = Math.atan2(dy, dx);
  knob.style.transform = `translate(calc(-50% + ${Math.cos(a) * kd}px), calc(-50% + ${Math.sin(a) * kd}px))`;
  const m = stickBits(dx, dy, stick);
  if (m !== stick) {
    const was = stick;
    stick = m;
    update();
    if (m && !was) haptic(4);
  }
});
/**
 * Stick angle -> direction bits, with hysteresis so a thumb resting near a sector edge doesn't flicker. Up and Down need
 * a steeper push for walkers (Down + Jump on a branch drops through it, Down holds you on a mushroom, Up enters a kiln):
 * a run with the thumb a little low must stay a run. Flyers climb and dive on Up/Down, so they get them sooner.
 */
function stickBits(dx: number, dy: number, cur: number): number {
  const ax = Math.abs(dx),
    ay = Math.abs(dy);
  if (Math.hypot(dx, dy) < R * (cur ? 0.24 : 0.3)) return 0;
  const flyer = ['matriarch', 'lance', 'flare'].includes(
    view?.form ?? net?.room?.slots[mySlot]?.role ?? 'glimmer',
  );
  const deg = (Math.atan2(ay, ax) * 180) / Math.PI; // 0 = sideways, 90 = straight up or down
  const vOn = flyer ? 30 : 48,
    vOff = flyer ? 22 : 38; // up/down sector, entering vs keeping
  const hOn = 66,
    hOff = 72; // left/right sector
  let m = 0;
  const hadH = cur & (B.L | B.R),
    hadV = cur & (B.U | B.D);
  if (deg < (hadH ? hOff : hOn)) m |= dx < 0 ? B.L : B.R;
  if (deg > (hadV ? vOff : vOn)) m |= dy < 0 ? B.U : B.D;
  return m;
}
const stickUp = (e: PointerEvent) => {
  if (e.pointerId !== stickId) return;
  stickId = -1;
  stick = 0;
  update();
  parkStick();
};
zone.addEventListener('pointerup', stickUp);
zone.addEventListener('pointercancel', stickUp);
addEventListener('resize', parkStick);
parkStick();

// ------------------------------------------------------------------ phone niceties
function goFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen)
    el.requestFullscreen({ navigationUI: 'hide' }).then(lockLandscape, () => {});
}
function lockLandscape() {
  const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
  o.lock?.('landscape').catch(() => {}); // Android in fullscreen; iPhones can't lock, so the page asks instead
  void keepAwake();
}
let wake: { release(): Promise<void> } | null = null;
async function keepAwake() {
  const nav = navigator as Navigator & {
    wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> };
  };
  if (wake || !nav.wakeLock) return;
  try {
    wake = await nav.wakeLock.request('screen');
  } catch {
    /* needs https; harmless without */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    wake = null;
    setMask(0);
    return;
  }
  if (playing) void keepAwake();
  linkTries = 0;
  if (!link) ensureLink(); // a locked phone's link often died; reopen it now
});
addEventListener('contextmenu', (e) => e.preventDefault());
// iOS Safari: pointer events alone don't stop it from treating a thumb as a scroll, pinch, double-tap zoom or text
// selection, and once it does it cancels the pointer (a dead stick). Cancelling the touches themselves keeps every
// touch on the controller ours. The top bar's Room button still needs its click, so it is left alone.
const padEl = $('#pad');
for (const t of ['touchstart', 'touchmove', 'touchend'] as const) {
  padEl.addEventListener(
    t,
    (e) => {
      if (!(e.target as HTMLElement).closest('#slotsBtn, #reportBtn, #over')) e.preventDefault();
    },
    { passive: false },
  );
}
// no pinch-zoom or double-tap zoom on the controller
// only on the controller itself: the join form and the room view stay zoomable (accessibility)
for (const t of ['gesturestart', 'gesturechange', 'dblclick'] as const)
  document.addEventListener(
    t,
    (e) => {
      if (!padEl.hidden) e.preventDefault();
    },
    { passive: false },
  );

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// the controller is a phone thing; a computer that lands here (a pasted link, say) is sent to the game
$('#anyway').addEventListener('click', () => show('join'));
show(isHandheld() || qs.has('anyway') ? 'join' : 'desktop');

// agent and debug hooks (AGENTS.md §5): inspect the link and relay connection, drop either, hold buttons
Object.assign(window, {
  lanternfallPad: {
    get link() {
      return link;
    },
    get net() {
      return net;
    },
    hold: (m: number) => {
      stick = 0;
      btns = 0;
      attack = 0;
      setMask(m);
    },
  },
});
