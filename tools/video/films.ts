// The films: a how-to-play walkthrough and a short promo. Each shot names a bot match (map + seed), where in it to
// start, how the camera moves and what is drawn over it. Moments are found by planning the match first (engine.plan),
// so a change to the sim or the bots re-finds them instead of breaking hard-coded ticks.
import { Film, Shot, MatchKey, Track, FrameCtx, plan, evs, at, beetleAt } from './engine';
import { score, MUSIC_BEAT } from './music';
import { compileTuning } from '../../src/sim/world';
import tuningJson from '../../data/tuning.json';

const TUN = compileTuning(tuningJson);
const secs = (ticks: number) => String(Math.round(ticks / 30) / 2);
const N = {
  wicks: TUN.wicks,
  sockets: `${Math.round(TUN.socketsBase + TUN.socketsPer)}–${Math.round(TUN.socketsBase + 4 * TUN.socketsPer)}`,
  light: secs(TUN.stoneLight),
  hold: secs(TUN.stoneHold),
}; // at 3v3; it scales with team size (holdFor)
const URL = 'lanternfall.madtsuki.com';
const TEAM = ['Dusk', 'Dawn'],
  CLS = ['dusk', 'dawn'];

// ------------------------------------------------------------------ overlay pieces
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** fade in over `inn` s from `start`, out over `out` s before the shot ends */
const fade = (c: FrameCtx, inn = 0.35, out = 0.35, start = 0) =>
  clamp01(Math.min((c.sec - start) / inn, c.left / out));
const op = (o: number, extra = '') => `style="opacity:${o.toFixed(3)};${extra}"`;
const rise = (o: number) => `translateY(${((1 - o) * 18).toFixed(1)}px)`;
const cap = (c: FrameCtx, kicker: string, title: string, body: string, icon?: string, start = 0.2) => {
  const o = fade(c, 0.35, 0.3, start);
  return `<div class="cap" ${op(o, `transform:translateX(-50%) ${rise(o)}`)}>${icon ? `<img src="ui/${icon}.svg">` : ''}<div><span class="kicker">${kicker}</span><h3>${title}</h3><p>${body}</p></div></div>`;
};
const ring = (c: FrameCtx, x: number, y: number, r: number, from = 0, to = 2.2) => {
  if (c.sec < from || c.sec > to) return '';
  const p = c.screen(x, y),
    k = (c.sec - from) / (to - from),
    o = Math.sin(Math.PI * clamp01(k)) ** 0.5,
    d = r * 2 * c.cam.zoom * (1 + 0.08 * Math.sin(c.sec * 7));
  return `<div class="ring" ${op(o, `left:${p.x}px;top:${p.y}px;width:${d}px;height:${d}px`)}></div>`;
};
const tag = (c: FrameCtx, x: number, y: number, text: string, cls: string, from = 0, to = 99) => {
  const o = clamp01(Math.min((c.sec - from) / 0.3, (to - c.sec) / 0.3, c.left / 0.3)),
    p = c.screen(x, y);
  return o > 0 ? `<div class="tag ${cls}" ${op(o, `left:${p.x}px;top:${p.y}px`)}>${text}</div>` : '';
};
const logo = (size = 150) =>
  `<div class="logo" style="font-size:${size}px" role="img"><img src="ui/mark.svg" alt=""><span>Lanternfall</span></div>`;
/** "Dawn wins!" over the frozen last moment of a match */
const winBeat = (c: FrameCtx, t: Track, hold: number) => {
  const o = clamp01((c.sec - (c.n / 30 - hold)) / 0.25) * clamp01(c.left / 0.25);
  return o > 0
    ? `<div class="beat ${CLS[t.winner]}" ${op(o, `transform:translateY(-50%) scale(${(0.94 + 0.06 * o).toFixed(3)})`)}>${TEAM[t.winner]} wins!</div>`
    : '';
};

// ------------------------------------------------------------------ finding moments in planned matches
const slotAlive = (t: Track, slot: number, a: number, b: number) => {
  for (let k = a; k <= b; k++) if (!t.alive[k][slot]) return false;
  return true;
};

/** a Glimmer who picks up a seed and walks it home in a few seconds, without dying */
function depositRun(t: Track, after = 0) {
  for (const d of evs(t, 'deposit', (e) => e.tick > after)) {
    const slot = d.slot as number;
    if (t.slots[slot].role !== 'glimmer') continue;
    const pick = evs(t, 'seed_picked', (e) => e.slot === slot && e.tick < d.tick).pop();
    if (!pick || evs(t, 'transform', (e) => e.slot === slot && e.tick > pick.tick && e.tick < d.tick).length)
      continue;
    const len = d.tick - pick.tick;
    if (len >= 150 && len <= 420 && slotAlive(t, slot, pick.tick, d.tick))
      return { slot, from: pick.tick, to: d.tick };
  }
  throw new Error('no deposit run');
}
/** a Matriarch's dive that takes someone out; prefer the rival Matriarch */
function diveKill(t: Track, after = 600) {
  const k = evs(t, 'kill', (e) => e.cause === 'dive' && e.tick > after);
  const best = k.find((e) => e.form === 'matriarch') ?? k[0];
  if (!best) throw new Error('no dive kill');
  return {
    slot: best.by as number,
    tick: best.tick,
    x: best.x as number,
    y: best.y as number,
    matriarch: best.form === 'matriarch',
  };
}
function kilnClaim(t: Track, after = 0) {
  const e = evs(t, 'kiln_claimed', (x) => x.tick > after)[0];
  if (!e) throw new Error('no kiln claim');
  return { slot: e.slot as number, tick: e.tick, kiln: t.kilns[e.kiln as number] };
}
function emberBirth(t: Track, after = 0) {
  const e = evs(
    t,
    'transform',
    (x) =>
      x.tick > after &&
      (x.form === 'lance' || x.form === 'flare') &&
      slotAlive(t, x.slot as number, x.tick, Math.min(x.tick + 300, t.endTick)),
  )[0];
  if (!e) throw new Error('no ember');
  return { slot: e.slot as number, tick: e.tick, form: e.form as string };
}
function emberKill(t: Track, after = 0) {
  const e = evs(t, 'kill', (x) => x.tick > after && (x.cause === 'lance' || x.cause === 'flare'))[0];
  if (!e) throw new Error('no ember kill');
  return { slot: e.by as number, tick: e.tick };
}
/** someone riding the beetle for at least 4 s */
function beetleRide(t: Track, after = 0) {
  for (const e of evs(t, 'beetle_mount', (x) => x.tick > after)) {
    const slot = e.slot as number;
    let k = e.tick;
    while (k < t.endTick && t.riding[k][slot]) k++;
    if (k - e.tick >= 240) return { slot, from: e.tick, to: k };
  }
  throw new Error('no beetle ride');
}
function stoneLit(t: Track, after = 0) {
  const e = evs(t, 'stone_lit', (x) => x.tick > after)[0];
  if (!e) throw new Error('no stone lit');
  return { tick: e.tick, stone: t.stones[e.stone as number], team: e.team as string };
}

// ------------------------------------------------------------------ matches (found with tools/video/scan.ts)
const M = (map: string, seed: number): MatchKey => ({ map, seed, size: 4, tier: 'gold' });
const MAIN = M('night_garden', 1); // a long, busy match on the default map
const WIN = {
  harvest: M('rootfall', 7),
  snuff: M('toadstool_ring', 1),
  procession: M('firefly_steps', 12),
  constellation: M('hollow_oak', 6),
};

/** a shot of the last `lead` seconds of a match won by `by`, holding the frozen end for `hold` s */
function ending(
  by: keyof typeof WIN,
  lead: number,
  hold: number,
  s: Partial<Shot>,
  over: (c: FrameCtx, t: Track) => string,
): Shot {
  const t = plan(WIN[by]);
  if (t.winBy !== by) throw new Error(`${WIN[by].map}/${WIN[by].seed} was won by ${t.winBy}, not ${by}`);
  return {
    match: WIN[by],
    from: t.endTick - Math.round(lead * 60),
    secs: lead + hold,
    ...s,
    overlay: (c) => over(c, t) + winBeat(c, t, hold),
  };
}

// ------------------------------------------------------------------ how to play
function howto(): Film {
  const t = plan(MAIN);
  const run = depositRun(t, 300);
  const dive = diveKill(t);
  const claim = kilnClaim(t);
  const ember = emberBirth(t, claim.tick);
  const dusk = t.hearths.find((h) => h.team === 'dusk')!,
    dawn = t.hearths.find((h) => h.team === 'dawn')!;

  const shots: Shot[] = [
    {
      match: MAIN,
      from: 240,
      secs: 5,
      hud: false,
      blur: (p) => 14 - 4 * p,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 0.6, 0.4))}>${logo()}<h2>How to play</h2><p>A team game for 4 to 10 fireflies: on one couch, with phones as controllers, or online.</p></div>`,
    },
    {
      match: MAIN,
      from: 540,
      secs: 8,
      overlay: (c) =>
        tag(c, dusk.x, dusk.y - 170, 'Dusk hearth', 'dusk', 0.6) +
        tag(c, dawn.x, dawn.y - 170, 'Dawn hearth', 'dawn', 0.9) +
        cap(
          c,
          'The night garden',
          'Dusk vs Dawn',
          'Two firefly colonies share one garden. The first team to finish <b>any one</b> of four goals wins.',
        ),
    },
    {
      match: MAIN,
      from: run.from - 80,
      secs: (run.to - run.from + 130) / 60,
      aim: { kind: 'slot', slot: run.slot },
      zoom: 1.9,
      overlay: (c) =>
        ring(c, at(t, c.tick, run.slot).x, at(t, c.tick, run.slot).y - 18, 44, 0.1, 2.4) +
        cap(
          c,
          'Role · Glimmer',
          'Glimmers gather',
          'Walk and jump. Touch a pod to pick up a <b>glowseed</b>, then carry it into your hearth.',
        ),
    },
    {
      match: MAIN,
      from: dive.tick - 300,
      secs: 6.5,
      aim: { kind: 'slot', slot: dive.slot },
      zoom: 1.6,
      overlay: (c) =>
        ring(c, at(t, c.tick, dive.slot).x, at(t, c.tick, dive.slot).y - 24, 56, 0.1, 2.2) +
        cap(
          c,
          'Role · Matriarch',
          'The Matriarch hunts',
          'She flies: flap to climb, then <b>dive</b>. A dive takes out anything it hits, even the rival Matriarch.',
        ),
    },
    {
      match: MAIN,
      from: claim.tick - 200,
      secs: 5.5,
      aim: { kind: 'point', x: claim.kiln.x, y: claim.kiln.y - 60 },
      zoom: 1.8,
      overlay: (c) =>
        ring(c, claim.kiln.x, claim.kiln.y - 55, 70, 2.2, 4.6) +
        cap(
          c,
          'Kilns',
          'Claim the kilns',
          'When your Matriarch touches a kiln, it turns your colour. Your Glimmers can use it now.',
        ),
    },
    {
      match: MAIN,
      from: ember.tick - 170,
      secs: 7.5,
      aim: { kind: 'slot', slot: ember.slot },
      zoom: 1.8,
      overlay: (c) =>
        ring(c, at(t, c.tick, ember.slot).x, at(t, c.tick, ember.slot).y - 22, 50, 2.4, 4.8) +
        cap(
          c,
          'Upgrades',
          'Become an Ember',
          'Bring a seed to a claimed kiln and stand still: become a flying <b>Lance</b> or <b>Flare Ember</b> that fights, or a fast <b>Gossamer</b>.',
        ),
    },
    {
      match: MAIN,
      from: ember.tick + 600,
      secs: 5,
      hud: false,
      blur: 12,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 0.4, 0.4))}><h1>Four ways to win</h1><div class="row">${[
          ['snuff', 'Snuff'],
          ['harvest', 'Harvest'],
          ['procession', 'Procession'],
          ['constellation', 'Constellation'],
        ]
          .map(
            ([k, n], i) =>
              `<div class="tile" ${op(fade(c, 0.3, 0.4, 0.4 + i * 0.25), `transform:${rise(fade(c, 0.3, 0.4, 0.4 + i * 0.25))}`)}><img src="ui/icon_win_${k}.svg"><h3>${n}</h3></div>`,
          )
          .join('')}</div><p>Finish any one first.</p></div>`,
    },
    ending('harvest', 7.5, 2, { aim: { kind: 'point', x: 0, y: 0 } }, (c, tr) =>
      cap(
        c,
        'Win · Harvest',
        'Fill your hearth',
        `Carry <b>${N.sockets} glowseeds</b> into your hearth. After <b>moonset</b> each one counts double.`,
        'icon_win_harvest',
      ),
    ),
    ending('snuff', 7.5, 2, {}, (c) =>
      cap(
        c,
        'Win · Snuff',
        'Snuff their Matriarch',
        `Take out the rival Matriarch <b>${N.wicks} times</b>. Each time, one of her wicks goes out.`,
        'icon_win_snuff',
      ),
    ),
    ending('procession', 8, 2, { aim: { kind: 'beetle' }, zoom: 1.5 }, () => ''),
    ending('constellation', 8, 2, {}, (c) =>
      cap(
        c,
        'Win · Constellation',
        'Light the moonstones',
        `Stand on a moonstone for <b>${N.light} s</b> to light it. Hold all three for <b>${N.hold} s</b>.`,
        'icon_win_constellation',
      ),
    ),
    {
      match: MAIN,
      from: ember.tick + 900,
      secs: 8,
      hud: false,
      blur: 12,
      overlay: (c) => `<div class="card" ${op(fade(c, 0.4, 0.4))}><h1>Controls</h1><table class="keys">
        <tr><th></th><th>Move</th><th>Jump / flap</th><th>Action</th><th>Ping Matriarch</th></tr>
        <tr><td>Keyboard</td><td><kbd>WASD</kbd> or arrows</td><td><kbd>J</kbd> <kbd>Space</kbd></td><td><kbd>K</kbd> <kbd>F</kbd></td><td><kbd>Q</kbd></td></tr>
        <tr><td>Gamepad</td><td>Stick or d-pad</td><td><kbd>A</kbd></td><td><kbd>X</kbd> <kbd>B</kbd></td><td><kbd>Y</kbd> <kbd>LB</kbd></td></tr>
        <tr><td>Phone</td><td colspan="4">Scan a room's code: your phone becomes the controller</td></tr>
      </table><p>Action is the Matriarch's dive and an Ember's attack. Hold a direction to aim it.</p></div>`,
    },
    {
      match: MAIN,
      from: ember.tick + 1400,
      secs: 5.5,
      hud: false,
      blur: (p) => 8 + 6 * p,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 0.5, 0.6))}>${logo(130)}<span class="pill">Play free in your browser</span><p class="seed" style="font-size:40px">${URL}</p></div>`,
    },
  ];
  // procession: the caption also follows the beetle's rider
  const pt = plan(WIN.procession);
  shots[9].overlay = (c) =>
    cap(
      c,
      'Win · Procession',
      'Ride the beetle home',
      'Touch the beetle to ride it toward your gate. Touch an enemy rider to tug them off.',
      'icon_win_procession',
    ) + winBeat(c, pt, 2);
  // harvest: watch the winner's hearth
  const ht = plan(WIN.harvest),
    hh = ht.hearths.find((h) => h.team === (ht.winner === 0 ? 'dusk' : 'dawn'))!;
  shots[7].aim = { kind: 'point', x: hh.x + (ht.winner === 0 ? 260 : -260), y: hh.y + 120 };
  shots[7].zoom = 1.45;
  // snuff: follow whoever lands the last blow
  const st = plan(WIN.snuff),
    last = evs(st, 'wick_lost').pop()!,
    killer = evs(st, 'kill', (e) => e.tick === last.tick && e.form === 'matriarch')[0];
  shots[8].aim = { kind: 'point', x: killer.x as number, y: (killer.y as number) - 80 };
  shots[8].zoom = 1.35;
  return { name: 'howto', shots, sfxGain: 0.6, musicGain: 0.45, music: (s) => score(s, { energy: 0.25 }) };
}

// ------------------------------------------------------------------ promo
function promo(): Film {
  const B = MUSIC_BEAT,
    BAR = B * 4;
  const t = plan(MAIN);
  const run = depositRun(t, 300);
  const dive = diveKill(t);
  const fight = emberKill(t, 600);
  const ride = beetleRide(t, 300);
  const stone = stoneLit(t, 300);
  const st = plan(WIN.snuff),
    last = evs(st, 'wick_lost').pop()!,
    killer = evs(st, 'kill', (e) => e.tick === last.tick && e.form === 'matriarch')[0];
  const ct = plan(WIN.constellation);
  const big = (c: FrameCtx, text: string, small = '', cls = 'ink') => {
    const o = fade(c, 0.18, 0.15);
    return `<div class="corner ${cls}" ${op(o, `transform:translateX(${((1 - o) * -30).toFixed(1)}px)`)}>${text}${small ? `<small>${small}</small>` : ''}</div>`;
  };
  const shots: Shot[] = [
    {
      match: MAIN,
      from: 200,
      secs: BAR * 1.5,
      hud: false,
      blur: (p) => 16 - 10 * p,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 1.2, 0.3))}>${logo(170)}<h2 ${op(fade(c, 0.5, 0.3, 1.6))}><span class="dusk">Dusk</span> vs <span class="dawn">Dawn</span></h2></div>`,
    },
    {
      match: MAIN,
      from: 700,
      secs: BAR,
      hud: false,
      zoom: (p) => 1.25 - 0.25 * p,
      aim: { kind: 'point', x: 960, y: 560 },
      overlay: (c) => big(c, 'Two firefly colonies.', 'One night garden.'),
    },
    {
      match: MAIN,
      from: run.to - 170,
      secs: BAR,
      hud: false,
      aim: { kind: 'slot', slot: run.slot },
      zoom: 2,
      overlay: (c) => big(c, 'Gather the light.'),
    },
    {
      match: MAIN,
      from: dive.tick - 46,
      secs: BAR,
      rate: 1,
      hud: false,
      aim: { kind: 'slot', slot: dive.slot },
      zoom: 2.1,
      smooth: 14,
      overlay: (c) => big(c, 'Dive.', '', 'dusk'),
    },
    {
      match: MAIN,
      from: fight.tick - 46,
      secs: BAR,
      rate: 1,
      hud: false,
      aim: { kind: 'slot', slot: fight.slot },
      zoom: 2.1,
      smooth: 14,
      overlay: (c) => big(c, 'Fight.', '', 'dawn'),
    },
    {
      match: MAIN,
      from: ride.from - 30,
      secs: BAR,
      hud: false,
      aim: { kind: 'beetle' },
      zoom: 1.8,
      overlay: (c) => big(c, 'Ride the beetle home.'),
    },
    {
      match: MAIN,
      from: stone.tick - 200,
      secs: BAR,
      hud: false,
      aim: { kind: 'point', x: stone.stone.x, y: stone.stone.y - 60 },
      zoom: 1.9,
      overlay: (c) => big(c, 'Light the moonstones.'),
    },
    {
      match: WIN.snuff,
      from: last.tick - 50,
      secs: BAR,
      rate: 1,
      hud: false,
      aim: { kind: 'point', x: killer.x as number, y: (killer.y as number) - 60 },
      zoom: 2,
      overlay: (c) => big(c, 'Snuff their Matriarch.'),
    },
    {
      match: WIN.constellation,
      from: ct.endTick - 150,
      secs: BAR,
      hud: true,
      overlay: (c) =>
        `<div class="beat" ${op(fade(c, 0.2, 0.2))}>Four ways to win.<small>One night to do it.</small></div>`,
    },
    {
      match: MAIN,
      from: 2400,
      secs: BAR * 1.5,
      hud: false,
      blur: 12,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 0.3, 0.3))}><h1>Bots, friends, or both</h1><div class="row">${[
          ['Couch', 'Two on one keyboard, or gamepads'],
          ['Phones', 'Scan a code: your phone is the controller'],
          ['Online', 'Rooms with friends anywhere'],
        ]
          .map(
            ([h, p], i) =>
              `<div class="tile" ${op(fade(c, 0.25, 0.3, 0.2 + i * B), `transform:${rise(fade(c, 0.25, 0.3, 0.2 + i * B))}`)}><h3>${h}</h3><p>${p}</p></div>`,
          )
          .join('')}</div></div>`,
    },
    {
      match: MAIN,
      from: 2800,
      secs: BAR * 2,
      hud: false,
      blur: (p) => 8 + 8 * p,
      overlay: (c) =>
        `<div class="card" ${op(fade(c, 0.4, 0.5))}>${logo(160)}<span class="pill" ${op(fade(c, 0.3, 0.5, B * 2))}>Play free in your browser</span><p class="seed" style="font-size:42px;opacity:${fade(c, 0.3, 0.5, B * 3).toFixed(3)}">${URL}</p></div>`,
    },
  ];
  return {
    name: 'promo',
    shots,
    sfxGain: 0.5,
    musicGain: 0.8,
    music: (s) => score(s, { drumsFrom: BAR * 1.5 - 0.01, energy: 0.9 }),
  };
}

// ------------------------------------------------------------------ gameplay
/** Plain play with the HUD and no captions: the source of the store GIF and screenshots (tools/video/media.ts). */
function gameplay(): Film {
  const t = plan(MAIN);
  const run = depositRun(t, 300);
  const dive = diveKill(t);
  const fight = emberKill(t, 600);
  const ride = beetleRide(t, 300);
  const ct = plan(WIN.constellation),
    pt = plan(WIN.procession);
  const shots: Shot[] = [
    { match: MAIN, from: 900, secs: 5, hud: true },
    { match: MAIN, from: run.to - 200, secs: 4, hud: true, aim: { kind: 'slot', slot: run.slot }, zoom: 1.7 },
    {
      match: MAIN,
      from: dive.tick - 90,
      secs: 3.5,
      hud: true,
      aim: { kind: 'slot', slot: dive.slot },
      zoom: 1.8,
      smooth: 14,
    },
    {
      match: MAIN,
      from: fight.tick - 120,
      secs: 3.5,
      hud: true,
      aim: { kind: 'slot', slot: fight.slot },
      zoom: 1.8,
      smooth: 14,
    },
    { match: MAIN, from: ride.from - 30, secs: 4, hud: true, aim: { kind: 'beetle' }, zoom: 1.6 },
    { match: WIN.constellation, from: ct.endTick - 420, secs: 4, hud: true },
    { match: WIN.procession, from: pt.endTick - 900, secs: 4, hud: true },
  ];
  return { name: 'gameplay', shots, sfxGain: 0.6, musicGain: 0.6, music: (s) => score(s, { energy: 0.7 }) };
}

export const films: Record<string, () => Film> = { howto, promo, gameplay };
export { beetleAt };
