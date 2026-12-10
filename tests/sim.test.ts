import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorld, WIDTH, wrapX, FLOOR, wdx } from '../src/sim/world';
import { createState, step, hashState, cloneState, B } from '../src/sim/sim';
import { runHeadless } from '../src/net/match';
import { verify } from '../src/net/replay';

test('same seed => identical match (determinism)', () => {
  const a = runHeadless(42, 5, 3600),
    b = runHeadless(42, 5, 3600);
  assert.equal(hashState(a.s), hashState(b.s));
  assert.equal(a.ndjson(), b.ndjson());
});

test('a recorded log replays to the same hashes', () => {
  const m = runHeadless(7, 5, 4000);
  const res = verify(m.ndjson());
  assert.ok(res.ok, `mismatch at ${res.mismatchAt}`);
  assert.ok(res.checked > 10);
});

test('golden replays still reproduce', () => {
  const dir = path.join(import.meta.dirname, 'golden');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson'));
  assert.ok(files.length > 0, 'no golden logs');
  for (const f of files) {
    const res = verify(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(res.ok, `${f}: first mismatch at tick ${res.mismatchAt}`);
  }
});

test('rollback: a cloned state re-simulates identically', () => {
  const w = makeWorld();
  const m = runHeadless(9, 5, 900);
  const snap = cloneState(m.s);
  const inputs = m.inputs.slice();
  const a = cloneState(snap),
    b = cloneState(snap);
  for (let i = 0; i < 300; i++) {
    step(a, inputs, w);
    step(b, inputs, w);
  }
  assert.equal(hashState(a), hashState(b));
});

test('mirror symmetry: left/right swapped inputs give mirrored states', () => {
  const w = makeWorld();
  const slots = [
    { team: 0, role: 'matriarch' },
    { team: 0, role: 'glimmer' },
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'matriarch' },
    { team: 1, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as const;
  const a = createState(w, slots as any),
    b = createState(w, slots.map((s) => ({ ...s, team: 1 - s.team })) as any);
  for (const s of [a, b]) {
    s.players[1].form = 'lance';
    s.players[4].form = 'flare';
  }
  let r = 777;
  const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const flip = (m: number) => (m & ~(B.L | B.R)) | (m & B.L ? B.R : 0) | (m & B.R ? B.L : 0);
  let inputs = slots.map(() => 0);
  for (let t = 0; t < 6000 && a.winner < 0; t++) {
    if (t % 6 === 0) inputs = slots.map(() => Math.floor(rnd() * 64));
    step(a, inputs, w);
    step(b, inputs.map(flip), w);
    for (let i = 0; i < slots.length; i++) {
      assert.ok(
        Math.abs(a.players[i].x - wrapX(WIDTH - b.players[i].x)) <= 2,
        `x diverged at tick ${a.tick} slot ${i}`,
      );
      assert.equal(a.players[i].y, b.players[i].y);
      assert.equal(a.players[i].alive, b.players[i].alive);
    }
  }
});

test('kiln upgrades stack: speed then weapon, or weapon then speed, a seed each time', () => {
  const w = makeWorld();
  const fresh = () => {
    const s = createState(w, [
      { team: 0, role: 'glimmer' },
      { team: 1, role: 'glimmer' },
    ] as any);
    for (const k of s.kilns) k.owner = 0;
    return s;
  };
  const kiln = (s: ReturnType<typeof fresh>, type: string) => s.kilns.findIndex((k) => k.type === type);
  const use = (s: ReturnType<typeof fresh>, i: number) => {
    const k = s.kilns[i],
      p = s.players[0];
    p.x = k.x;
    p.y = k.y;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    // walkers hold Up; an Ember hovers still (Up is how it climbs)
    const walker = p.form === 'glimmer' || p.form === 'gossamer';
    for (let t = 0; t < 120; t++) step(s, [walker ? B.U : 0, 0], w);
  };
  let s = fresh();
  s.players[0].carrying = true;
  use(s, kiln(s, 'gossamer'));
  assert.deepEqual([s.players[0].form, s.players[0].swift], ['gossamer', true]);
  s.players[0].carrying = true;
  use(s, kiln(s, 'lance'));
  assert.deepEqual([s.players[0].form, s.players[0].swift], ['lance', true]);
  s = fresh();
  s.players[0].carrying = true;
  use(s, kiln(s, 'flare'));
  assert.deepEqual([s.players[0].form, s.players[0].swift], ['flare', false]);
  use(s, kiln(s, 'gossamer'));
  assert.deepEqual([s.players[0].form, s.players[0].swift], ['flare', false], 'speed needs a seed');
  s.players[0].carrying = true;
  use(s, kiln(s, 'gossamer'));
  assert.deepEqual([s.players[0].form, s.players[0].swift], ['flare', true]);
  s.players[0].carrying = true;
  use(s, kiln(s, 'flare'));
  assert.ok(s.players[0].carrying, 'a seed was spent re-forging into the same weapon');
  use(s, kiln(s, 'lance'));
  assert.equal(s.players[0].form, 'lance');
});

test('the beetle takes holding Down to board or tug; after hopping off there is a wait before boarding again', () => {
  for (const map of ['night_garden', 'hollow_oak', 'firefly_steps']) {
    const w = makeWorld(map);
    const s = createState(w, [
      { team: 0, role: 'glimmer' },
      { team: 1, role: 'glimmer' },
    ] as any);
    const p = s.players[0],
      q = s.players[1];
    p.x = s.beetle.x;
    p.y = FLOOR;
    p.vy = 0;
    for (let t = 0; t < 30; t++) step(s, [0, 0], w);
    assert.ok(!p.riding, `${map}: boarded just by touching it`);
    for (let t = 0; t < 3; t++) step(s, [B.D, 0], w);
    assert.ok(p.riding, `${map}: did not board holding Down`);
    for (let t = 0; t < 30; t++) step(s, [t === 2 ? B.JUMP : 0, 0], w);
    assert.ok(!p.riding, `${map}: could not jump off`);
    // holding Down on it straight away does nothing until the remount wait is over
    let back = -1;
    for (let t = 0; t < w.tun.beetleRemount + 60 && back < 0; t++) {
      p.x = s.beetle.x;
      p.y = FLOOR;
      p.vx = 0;
      p.vy = 0; // (jumping off can land on a ledge over it)
      step(s, [B.D, 0], w);
      if (p.riding) back = t;
    }
    assert.ok(back >= w.tun.beetleRemount - 30, `${map}: boarded again after ${back} ticks`);
    // an enemy touching the rider does nothing; holding Down starts the tug
    q.shield = 0;
    q.x = s.beetle.x;
    q.y = FLOOR;
    q.vy = 0;
    const ev = [];
    for (let t = 0; t < 10; t++) {
      q.x = s.beetle.x;
      ev.push(...step(s, [0, 0], w));
    }
    assert.ok(!ev.some((e) => e.e === 'tug'), `${map}: tug started by touch`);
    for (let t = 0; t < 3; t++) {
      q.x = s.beetle.x;
      ev.push(...step(s, [0, B.D], w));
    }
    assert.ok(
      ev.some((e) => e.e === 'tug' && e.slot === q.slot),
      `${map}: holding Down did not start a tug`,
    );
  }
});

test('a rider under a low branch can be hit from below and from the side', () => {
  // every map has a branch row just over the saddle; on Night Garden the beetle starts right under one
  const TILE = 40 * 256;
  for (const map of ['night_garden', 'toadstool_ring']) {
    const w = makeWorld(map);
    const ride = () => {
      const s = createState(w, [
        { team: 0, role: 'glimmer' },
        { team: 1, role: 'matriarch' },
        { team: 1, role: 'glimmer' },
      ] as any);
      const r = s.players[0];
      // park the beetle under a branch in the row just over the rider's head
      const rowOver = Math.floor((FLOOR - 80 * 256 - 1) / TILE);
      const col = w.map.tiles[rowOver]
        .split('')
        .findIndex(
          (t, c) => t === '=' && w.map.tiles[rowOver][c + 1] === '=' && w.map.tiles[rowOver][c - 1] === '=',
        );
      assert.ok(col > 0, `${map}: no branch over the saddle`);
      s.beetle.x = col * TILE + TILE / 2;
      r.x = s.beetle.x;
      r.y = FLOOR;
      r.vy = 0;
      r.shield = 0;
      for (let t = 0; t < 3; t++) step(s, [B.D, 0, 0], w);
      assert.ok(r.riding, `${map}: did not board`);
      for (const p of s.players) p.shield = 0;
      return s;
    };
    // a Matriarch climbing from the floor beneath bumps the branch and her upward dive reaches the rider
    let s = ride();
    const m = s.players[1];
    m.x = s.beetle.x;
    m.y = FLOOR;
    m.vy = 0;
    let ev: any[] = [];
    for (let t = 0; t < 40 && s.players[0].alive; t++)
      ev.push(...step(s, [0, t < 30 ? B.U : B.U | B.ACT, 0], w));
    assert.ok(
      ev.some((e) => e.e === 'dive') && !s.players[0].alive,
      `${map}: an upward dive from under the branch missed the rider`,
    );
    // a Flare at saddle height shoots it from the side, under the branch
    s = ride();
    const f = s.players[2];
    f.form = 'flare';
    f.x = s.beetle.x + 200 * 256;
    f.y = FLOOR - 80 * 256;
    f.vy = 0;
    f.facing = -1;
    ev = [];
    for (let t = 0; t < 60 && s.players[0].alive; t++) {
      f.y = FLOOR - 80 * 256;
      f.vy = 0;
      ev.push(...step(s, [0, 0, t === 0 ? B.ACT : 0], w));
    }
    assert.ok(!s.players[0].alive, `${map}: a level shot under the branch did not reach the rider`);
  }
});

test('each pod keeps its own clock, restarted by every pick', () => {
  const w = makeWorld();
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const [a, b] = s.players,
    pod = s.pods[0],
    other = s.pods[1];
  b.alive = false;
  b.respawn = 99999;
  a.shield = 0;
  pod.seeds = 1;
  pod.t = 500;
  other.seeds = 1;
  other.t = 500;
  a.x = pod.x;
  a.y = pod.y;
  a.vx = a.vy = 0;
  step(s, [0, 0], w);
  assert.ok(a.carrying, 'picked the seed');
  assert.equal(pod.seeds, 0);
  assert.ok(pod.t <= 1, 'the pick restarted the clock of this pod');
  assert.ok(other.t > 500, 'other pods keep counting');
});

test('a contested moonstone keeps its progress; it resets only when the lighting team steps off', () => {
  const w = makeWorld();
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const [a, b] = s.players,
    st = s.stones[0],
    half = w.tun.stoneLight >> 1;
  a.shield = 0;
  b.shield = 0;
  const away = () => {
    b.x = st.x + (400 << 8);
    b.y = st.y;
  };
  const run = (n: number, bOn: boolean, aOn = true) => {
    for (let t = 0; t < n; t++) {
      if (aOn) {
        a.x = st.x;
        a.y = st.y;
      } else {
        a.x = st.x - (400 << 8);
        a.y = st.y;
      }
      if (bOn) {
        b.x = st.x;
        b.y = st.y;
      } else away();
      a.vx = a.vy = b.vx = b.vy = 0;
      step(s, [0, 0], w);
    }
  };
  run(half, false);
  const p = st.prog;
  assert.ok(p >= half - 1, 'Dusk lit half of it');
  run(120, true);
  assert.equal(st.prog, p, 'both teams on it: progress holds');
  assert.equal(st.progTeam, 0);
  run(w.tun.stoneLight - p + 2, false);
  assert.equal(st.owner, 0, 'the challenger gone, Dusk finishes from where it was');
  const s2 = st;
  s2.owner = -1;
  s2.prog = 0;
  s2.progTeam = -1;
  run(half, false);
  run(1, false, false);
  assert.equal(st.prog, 0, 'stepping off resets it');
});

test('every firefly but the Matriarch lights moonstones: Glimmer, Gossamer, Lance and Flare', () => {
  const w = makeWorld();
  for (const form of ['glimmer', 'gossamer', 'lance', 'flare', 'matriarch'] as const) {
    const s = createState(w, [
      { team: 0, role: form === 'matriarch' ? 'matriarch' : 'glimmer' },
      { team: 1, role: 'glimmer' },
    ] as any);
    const p = s.players[0],
      st = s.stones[0];
    p.form = form;
    p.shield = 0;
    s.players[1].alive = false;
    s.players[1].respawn = 9999;
    const ev = [];
    for (let t = 0; t < w.tun.stoneLight + 5; t++) {
      p.x = st.x;
      p.y = st.y;
      p.vx = 0;
      p.vy = 0;
      ev.push(...step(s, [0, 0], w));
    }
    assert.equal(
      ev.some((e) => e.e === 'stone_lit' && e.team === 'dusk'),
      form !== 'matriarch',
      `${form} lighting a moonstone`,
    );
  }
});

test('standing still at a kiln: our own starts the upgrade, one we do not own calls the Matriarch once', () => {
  const w = makeWorld();
  const s = createState(w, [
    { team: 0, role: 'matriarch' },
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const p = s.players[1],
    k = s.kilns.findIndex((x) => x.type === 'lance');
  const stand = (n: number, mask = 0) => {
    const ev = [];
    for (let t = 0; t < n; t++) {
      p.x = s.kilns[k].x;
      p.y = s.kilns[k].y;
      p.vy = 0;
      p.onGround = true;
      ev.push(...step(s, [0, mask, 0], w));
    }
    return ev;
  };
  // someone else's kiln: after 1.5 s one automatic ping, no upgrade, and no second ping however long we wait
  s.kilns[k].owner = 1;
  p.carrying = true;
  const waited = stand(w.tun.kilnPingWait + 200);
  assert.equal(
    waited.filter((e) => e.e === 'ping' && e.slot === p.slot && e.auto).length,
    1,
    'expected exactly one automatic ping',
  );
  assert.ok(!waited.some((e) => e.e === 'kiln_enter'));
  // walking about at our own kiln does nothing; standing still for a second starts the upgrade without Up
  s.kilns[k].owner = 0;
  p.ping = 0;
  assert.ok(!stand(120, B.R).some((e) => e.e === 'kiln_enter'), 'entered while walking');
  const ev = stand(w.tun.kilnAutoWait + 2);
  assert.ok(
    ev.some((e) => e.e === 'kiln_enter' && e.slot === p.slot),
    'standing still did not start the upgrade',
  );
});

test('depositing a seed takes a second and holds the carrier in place', () => {
  const w = makeWorld();
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const p = s.players[0],
    h = w.hearths[0];
  p.x = h.x;
  p.y = h.y;
  p.carrying = true;
  let at = -1;
  for (let t = 1; t <= 90 && at < 0; t++) {
    if (step(s, [B.R, 0], w).some((e) => e.e === 'deposit')) at = t;
  }
  assert.equal(s.hearth[0], 1);
  assert.ok(at >= w.tun.depositTicks && at <= w.tun.depositTicks + 2, `deposited at tick ${at}`);
  assert.ok(Math.abs(p.x - h.x) <= 4 * 256, 'held in place while depositing (one step on the arrival tick)');
});

test('a missed dive is a whiff, and holding flap keeps her flying', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(3, 2, [{ team: 0, role: 'matriarch' }]);
  const s = createState(w, slots, 3);
  const me = s.players.findIndex((p) => p.team === 0 && p.role === 'matriarch');
  const masks = new Array(slots.length).fill(0);
  // hold flap: she keeps climbing for two seconds instead of flapping once
  masks[me] = B.JUMP;
  const y0 = s.players[me].y;
  let flaps = 0;
  for (let i = 0; i < 120; i++)
    flaps += step(s, masks, w).filter((e) => e.e === 'flap' && e.slot === me).length;
  assert.ok(flaps >= 4, `only ${flaps} flaps while holding`);
  assert.ok(s.players[me].y < y0, 'did not gain height');
  // dive into empty air: a whiff
  s.players[me].shield = 0;
  masks[me] = B.ACT;
  const ev = [];
  for (let i = 0; i < w.tun.mDiveTicks + 2; i++) {
    ev.push(...step(s, masks, w));
    masks[me] = 0;
  }
  assert.ok(
    ev.some((e) => e.e === 'whiff' && e.slot === me),
    'no whiff event',
  );
});

test('a Matriarch dive lands unless the rival dives straight back', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(4, 2, [{ team: 0, role: 'matriarch' }]);
  const setup = () => {
    const s = createState(w, slots, 4);
    const a = s.players.find((p) => p.team === 0 && p.role === 'matriarch')!,
      b = s.players.find((p) => p.team === 1 && p.role === 'matriarch')!;
    for (const p of [a, b]) {
      p.shield = 0;
      p.y = 300 * 256;
    }
    a.x = 900 * 256;
    b.x = 980 * 256;
    a.facing = 1;
    b.facing = -1;
    return { s, a, b };
  };
  const masks = (s: ReturnType<typeof createState>, ma: number, mb: number, a: number, b: number) => {
    const m = new Array(slots.length).fill(0);
    m[a] = ma;
    m[b] = mb;
    return m;
  };
  // side dive into a hovering rival: she cannot block
  {
    const { s, a, b } = setup();
    const ev = [];
    for (let i = 0; i < 12; i++)
      ev.push(...step(s, masks(s, i === 0 ? B.R | B.ACT : 0, 0, a.slot, b.slot), w));
    assert.ok(
      ev.some((e) => e.e === 'kill' && e.victim === b.slot && e.cause === 'dive'),
      'side dive on a hovering Matriarch did not land',
    );
  }
  // both dive at each other at the same height: bounce
  {
    const { s, a, b } = setup();
    const ev = [];
    for (let i = 0; i < 12; i++)
      ev.push(...step(s, masks(s, i === 0 ? B.R | B.ACT : 0, i === 0 ? B.L | B.ACT : 0, a.slot, b.slot), w));
    assert.ok(
      ev.some((e) => e.e === 'clash'),
      'head-on dives did not clash',
    );
    assert.ok(!ev.some((e) => e.e === 'kill' && e.cause === 'dive'), 'head-on dives killed someone');
  }
  // two diving Matriarchs never both die: every pair of dive directions and offsets ends with one winner or a bounce
  const dirs = [B.L, B.R, B.U, B.D, B.L | B.U, B.L | B.D, B.R | B.U, B.R | B.D];
  for (const da of dirs)
    for (const db of dirs)
      for (const [ox, oy] of [
        [40, 0],
        [80, 0],
        [30, 30],
        [0, 60],
        [60, -40],
      ]) {
        const { s, a, b } = setup();
        b.x = a.x + ox * 256;
        b.y = a.y + oy * 256;
        const dead = new Set<number>();
        for (let i = 0; i < 14; i++)
          for (const e of step(
            s,
            masks(s, i === 0 ? da | B.ACT : 0, i === 0 ? db | B.ACT : 0, a.slot, b.slot),
            w,
          ))
            if (e.e === 'kill' && e.cause === 'dive') dead.add(e.victim as number);
        assert.ok(dead.size < 2, `both Matriarchs died: dirs ${da}/${db} offset ${ox},${oy}`);
      }
});

test('Matriarch vs Lance joust: the Lance wins only with a well-timed thrust', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(5, 2, [{ team: 0, role: 'matriarch' }]);
  const outcome = (strikeAt: number) => {
    const s = createState(w, slots, 5);
    const q = s.players.find((p) => p.team === 0 && p.role === 'matriarch')!,
      l = s.players.find((p) => p.team === 1 && p.role === 'glimmer')!;
    for (const p of [q, l]) {
      p.shield = 0;
      p.y = 300 * 256;
    }
    l.form = 'lance';
    q.x = 900 * 256;
    l.x = 1010 * 256;
    q.facing = 1;
    l.facing = -1;
    for (let i = 0; i < 20; i++) {
      const m = new Array(slots.length).fill(0);
      m[q.slot] = i === 0 ? B.R | B.ACT : 0;
      m[l.slot] = i === strikeAt ? B.ACT : 0;
      l.y = 300 * 256;
      l.vy = 0; // hold the Lance level in the air
      for (const e of step(s, m, w)) if (e.e === 'kill') return e.victim === q.slot ? 'lance' : 'queen';
    }
    return 'none';
  };
  const res = Array.from({ length: 14 }, (_, k) => outcome(k));
  const lance = res.filter((r) => r === 'lance').length,
    queen = res.filter((r) => r === 'queen').length;
  assert.ok(lance >= 1, `the Lance never wins: ${res.join(' ')}`);
  assert.ok(queen > lance, `the Matriarch should win most timings: ${res.join(' ')}`);
});

test('every map is mirror-fair and a Glimmer can reach every object and get back', async () => {
  const { MAPS, fp } = await import('../src/sim/world');
  const { navsFor, nodeNear, nodeFor, route } = await import('../src/ai/nav');
  for (const [id, map] of Object.entries(MAPS)) {
    for (const row of map.tiles)
      assert.equal(row, [...row].reverse().join(''), `${id} is not mirror-symmetric`);
    const w = makeWorld(id),
      navs = navsFor(w);
    for (const kind of ['glimmer', 'carry'] as const)
      for (const team of ['dusk', 'dawn'] as const) {
        const nav = navs[kind];
        const from = nodeNear(nav, fp(map.spawns[team].glimmers[0][0]), fp(map.spawns[team].glimmers[0][1]));
        for (const o of map.objects) {
          if (o.type === 'lantern_post' || o.type === 'beetle_gate') continue;
          // the beetle may start over a pit (it walks over them): board it from the floor beside it
          const to = o.type === 'beetle' ? nodeFor(nav, fp(o.x), fp(o.y)) : nodeNear(nav, fp(o.x), fp(o.y));
          assert.ok(to >= 0, `${id}: ${o.id} is not on a surface`);
          if (from === to) continue;
          assert.ok(
            route(nav, from, to).edge && route(nav, to, from).edge,
            `${id}: a ${kind} ${team} Glimmer cannot reach ${o.id} and back`,
          );
        }
      }
    // no traps: every surface a walker can get to leads back to its spawn (Rootfall's seam shaft, deeper than a jump,
    // held Glimmers that fell in for the rest of the match)
    for (const kind of ['glimmer', 'carry', 'gossamer'] as const) {
      const nav = navs[kind];
      const spawn = map.spawns.dusk.glimmers[0];
      const from = nodeNear(nav, fp(spawn[0]), fp(spawn[1]));
      const into = new Map<number, number[]>();
      for (const node of nav.nodes)
        for (const edge of node.edges) into.set(edge.to, [...(into.get(edge.to) ?? []), node.id]);
      const spread = (start: number, next: (node: number) => number[]) => {
        const seen = new Set([start]);
        const queue = [start];
        while (queue.length)
          for (const node of next(queue.pop()!))
            if (!seen.has(node)) {
              seen.add(node);
              queue.push(node);
            }
        return seen;
      };
      const reached = spread(from, (node) => nav.nodes[node].edges.map((edge) => edge.to));
      const leadsBack = spread(from, (node) => into.get(node) ?? []);
      const traps = [...reached].filter((node) => !leadsBack.has(node));
      const where = traps.map((node) => `col ${nav.nodes[node].col} row ${nav.nodes[node].row}`);
      assert.deepEqual(where, [], `${id}: a ${kind} walker can get to these surfaces but never back out`);
    }
  }
});

test('the spawn shield ends when a firefly picks up a seed, so a respawn cannot deposit untouchable', async () => {
  const w = makeWorld('rootfall');
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const p = s.players[0];
  p.shield = w.tun.shield;
  s.loose.push({ x: p.x, y: p.y - 4 * 256, vx: 0, vy: 0, onGround: true, drop: 0, roll: 0, ledge: -1 });
  step(s, [0, 0], w);
  assert.ok(p.carrying, 'did not pick up the seed');
  assert.equal(p.shield, 0, 'still shielded while carrying');
});

test('a carrier taken out in its hearth mouth drops a seed that rolls off the hearth ledge, on every map', async () => {
  const { MAPS, fp, wdx } = await import('../src/sim/world');
  const { droppedSeed } = await import('../src/sim/sim');
  for (const id of Object.keys(MAPS)) {
    const w = makeWorld(id);
    for (const team of [0, 1]) {
      const hearth = w.hearths[team];
      for (let dx = -110; dx <= 110; dx += 10)
        for (const lift of [0, 40, 80]) {
          const s = createState(w, [
            { team, role: 'glimmer' },
            { team: 1 - team, role: 'glimmer' },
          ] as any);
          for (const p of s.players) {
            p.alive = false;
            p.respawn = 9999;
          }
          const carrier = s.players[0];
          carrier.x = hearth.x + fp(dx);
          carrier.y = hearth.y - fp(lift);
          s.loose.push(droppedSeed(w, carrier));
          for (let i = 0; i < 600; i++) step(s, [0, 0], w);
          const seed = s.loose[0];
          const onLedge = Math.abs(wdx(seed.x, hearth.x)) < fp(300) && Math.abs(seed.y - hearth.y) < fp(20);
          assert.ok(
            !onLedge,
            `${id} team ${team}: a seed dropped at dx ${dx}, ${lift} px up stayed by the hearth`,
          );
        }
    }
  }
});

test('a mushroom under the beetle does not throw a firefly going to board it', async () => {
  const w = makeWorld('toadstool_ring');
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ] as any);
  const p = s.players[0];
  // the beetle starts over the centre caps
  p.x = s.beetle.x - 30 * 256;
  p.y = FLOOR;
  p.vy = 0;
  p.onGround = true;
  const ev = step(s, [B.R, 0], w);
  assert.ok(!ev.some((e) => e.e === 'bounce'), 'thrown by the cap under the beetle');
  for (let i = 0; i < 3; i++) step(s, [B.D, 0], w);
  assert.ok(p.riding, 'could not board from the cap');
});

test('Embers carry seeds: pick up, deposit, re-forge at a kiln, ride the beetle', async () => {
  const { lineup } = await import('../src/net/match');
  const { FLOOR, fp } = await import('../src/sim/world');
  const w = makeWorld();
  const slots = lineup(6, 3);
  const s = createState(w, slots, 6);
  const e = s.players.find((p) => p.team === 0 && p.role === 'glimmer')!;
  const g = s.players.find((p) => p.team === 0 && p.role === 'glimmer' && p.slot !== e.slot)!;
  const others = s.players.filter((p) => p !== e && p !== g);
  const run = (n: number, mask: (i: number) => number, mg: (i: number) => number = () => 0) => {
    const ev = [];
    for (let i = 0; i < n; i++) {
      for (const p of others) {
        p.alive = false;
        p.respawn = 999;
      }
      const m = new Array(slots.length).fill(0);
      m[e.slot] = mask(i);
      m[g.slot] = mg(i);
      ev.push(...step(s, m, w));
    }
    return ev;
  };
  e.form = 'lance';
  e.shield = 0;
  // pick up at a pod
  const pod = s.pods[0];
  e.x = pod.x;
  e.y = pod.y;
  e.vy = 0;
  assert.ok(
    run(2, () => 0).some((x) => x.e === 'seed_picked' && x.slot === e.slot),
    'Ember did not pick up a seed',
  );
  assert.ok(e.carrying);
  // carrying doesn't stop it fighting
  assert.ok(
    run(3, (i) => (i === 1 ? B.ACT : 0)).some((x) => x.e === 'strike'),
    'a carrying Ember could not attack',
  );
  e.cd = 0;
  e.strike = 0;
  // deposit at the hearth: flying through the mouth starts nothing, hovering still there does
  const h = w.hearths[0];
  const before = s.hearth[0];
  const pass = [];
  for (let i = 0; i < 40; i++) {
    e.x = h.x + fp(i % 2 ? 2 : -2);
    e.y = h.y;
    e.vy = 0;
    pass.push(...run(1, () => (i % 2 ? B.L : B.R)));
  }
  assert.ok(!pass.some((x) => x.e === 'deposit_start'), 'an Ember flying past its hearth started a deposit');
  const dep = [];
  for (let i = 0; i < w.tun.emberDepositStill + w.tun.emberDepositTicks + 5; i++) {
    if (i === w.tun.emberDepositStill + w.tun.depositTicks + 2)
      assert.ok(e.carrying && e.dep > 0, 'an Ember deposited as fast as a walker');
    e.x = h.x;
    e.y = h.y;
    e.vy = 0;
    dep.push(...run(1, () => 0));
  }
  assert.ok(
    dep.some((x) => x.e === 'deposit' && x.slot === e.slot) && s.hearth[0] === before + 1 && !e.carrying,
    'Ember did not deposit',
  );
  // a seed re-forges: lance -> flare at the team's flare kiln
  const ki = s.kilns.findIndex((k) => k.type === 'flare');
  s.kilns[ki].owner = 0;
  e.carrying = true;
  e.x = s.kilns[ki].x;
  e.y = s.kilns[ki].y;
  e.vy = 0;
  // flying up through it (Up held, as a flyer climbs) does not re-forge
  for (let i = 0; i < 20; i++) {
    e.x = s.kilns[ki].x;
    e.y = s.kilns[ki].y;
    run(1, () => B.U);
  }
  assert.equal(e.form, 'lance', 'flying up through a kiln re-forged the Ember');
  e.x = s.kilns[ki].x;
  e.y = s.kilns[ki].y;
  e.vy = 0;
  run(w.tun.kilnAutoWait + w.tun.kilnTicks + 3, () => 0);
  assert.equal(e.form, 'flare');
  assert.ok(!e.carrying, 'the seed was not spent');
  // with no seed, the Gossamer kiln does nothing for an Ember now
  const gi = s.kilns.findIndex((k) => k.type === 'gossamer');
  s.kilns[gi].owner = 0;
  e.x = s.kilns[gi].x;
  e.y = s.kilns[gi].y;
  e.vy = 0;
  run(w.tun.kilnAutoWait + w.tun.kilnTicks + 3, () => 0);
  assert.ok(!e.swift, 'free speed upgrade without a seed');
  // ride the beetle: flying past does nothing, holding Down boards, jump gets off
  e.x = s.beetle.x;
  e.y = FLOOR;
  e.vy = 0;
  run(1, () => 0);
  assert.ok(!e.riding, 'an Ember boarded just by touching');
  e.x = s.beetle.x;
  e.y = FLOOR;
  e.vy = 0;
  assert.ok(
    run(2, () => B.D).some((x) => x.e === 'beetle_mount' && x.slot === e.slot),
    'Ember could not board with Down',
  );
  const x0 = s.beetle.x;
  run(30, () => 0);
  assert.ok(s.beetle.x < x0, 'the beetle did not walk for an Ember rider');
  assert.ok(
    run(3, (i) => (i === 0 ? B.JUMP : 0)).some((x) => x.e === 'dismount' && x.slot === e.slot) && !e.riding,
    'Ember could not get off',
  );
  // a Glimmer carrying a seed can board too, and keeps the seed
  e.x = 200 * 256;
  e.y = 200 * 256;
  g.carrying = true;
  g.x = s.beetle.x;
  g.y = FLOOR;
  g.vy = 0;
  assert.ok(
    run(2, () => 0).every((x) => x.e !== 'beetle_mount'),
    'a carrier boarded by touch',
  );
  g.x = s.beetle.x;
  g.y = FLOOR;
  g.vy = 0;
  assert.ok(
    run(
      2,
      () => 0,
      () => B.D,
    ).some((x) => x.e === 'beetle_mount' && x.slot === g.slot),
    'a carrier could not board',
  );
  assert.ok(g.carrying, 'the carrier lost the seed on boarding');
});

test('branches are solid from below for flyers; walkers jump up through; Down sinks flyers through', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld('night_garden');
  // Night Garden row 11 (y 440) has a branch over columns 11-16: x 540 is under it
  assert.equal(w.map.tiles[11][13], '=');
  const slots = lineup(8, 3, [{ team: 0, role: 'matriarch' }]);
  const s = createState(w, slots, 8);
  const q = s.players.find((p) => p.team === 0 && p.role === 'matriarch')!,
    g = s.players.find((p) => p.team === 0 && p.role === 'glimmer')!;
  const e = s.players.find((p) => p.team === 1 && p.role === 'glimmer')!;
  for (const p of s.players)
    if (p !== q && p !== g && p !== e) {
      p.alive = false;
      p.respawn = 9999;
    }
  q.x = 540 * 256;
  q.y = 560 * 256;
  e.form = 'lance';
  e.x = 600 * 256;
  e.y = 560 * 256;
  g.x = 500 * 256;
  g.y = 550 * 256;
  g.vy = w.tun.gJump;
  g.onGround = false;
  let qTop = Infinity,
    eTop = Infinity,
    gTop = Infinity;
  for (let i = 0; i < 60; i++) {
    const m = new Array(slots.length).fill(0);
    m[q.slot] = B.JUMP;
    m[e.slot] = B.JUMP;
    step(s, m, w);
    qTop = Math.min(qTop, q.y);
    eTop = Math.min(eTop, e.y);
    gTop = Math.min(gTop, g.y);
  }
  assert.ok(qTop >= 480 * 256, `Matriarch flew up through a branch (${qTop / 256})`);
  assert.ok(eTop >= 480 * 256, `Ember flew up through a branch (${eTop / 256})`);
  assert.ok(gTop <= 440 * 256, `Glimmer could not jump up through a branch (${gTop / 256})`);
  // from above, Down still sinks a flyer through
  q.x = 540 * 256;
  q.y = 440 * 256;
  q.vy = 0;
  for (let i = 0; i < 30; i++) {
    const m = new Array(slots.length).fill(0);
    m[q.slot] = B.D;
    step(s, m, w);
  }
  assert.ok(q.y > 480 * 256, 'holding Down did not sink the Matriarch through the branch');
});

test('ping: any number of fireflies can ping at once, busy or not; arrival answers, a second ping cancels', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(9, 3, [{ team: 0, role: 'matriarch' }]);
  const s = createState(w, slots, 9);
  const q = s.players.find((p) => p.team === 0 && p.role === 'matriarch')!;
  const [g1, g2] = s.players.filter((p) => p.team === 0 && p.role === 'glimmer');
  for (const p of s.players)
    if (p.team === 1) {
      p.alive = false;
      p.respawn = 9999;
    }
  q.x = 300 * 256;
  q.y = 200 * 256;
  g1.x = 1000 * 256;
  g2.x = 1200 * 256;
  const tap = (who: { slot: number }[], extra = 0) => {
    const m = new Array(slots.length).fill(0);
    for (const x of who) m[x.slot] = B.PING;
    if (extra) m[q.slot] = extra;
    q.y = 200 * 256;
    q.vy = 0;
    return step(s, m, w);
  };
  // she dives; both ping in that moment: both go through, flagged busy
  tap([], B.ACT | B.R);
  let ev = tap([g1, g2]);
  assert.ok(g1.ping > 0 && g2.ping > 0, 'two fireflies could not ping at once');
  assert.ok(
    ev.filter((e) => e.e === 'ping').every((e) => e.busy === 'diving'),
    'pings during a dive should say she is busy',
  );
  tap([]);
  ev = tap([g1]);
  assert.ok(
    ev.some((e) => e.e === 'ping_end' && e.slot === g1.slot && e.why === 'cancelled') &&
      g1.ping === 0 &&
      g2.ping > 0,
    'pinging again did not cancel only that ping',
  );
  // she arrives at g2: answered
  q.x = g2.x;
  q.y = g2.y;
  ev = step(s, new Array(slots.length).fill(0), w);
  assert.ok(
    ev.some((e) => e.e === 'ping_end' && e.slot === g2.slot && e.why === 'answered') && g2.ping === 0,
    'arrival did not answer the ping',
  );
  // an unanswered ping runs out
  tap([g1]);
  ev = [];
  for (let i = 0; i < w.tun.pingTicks + 2; i++) ev.push(...tap([]));
  assert.ok(
    ev.some((e) => e.e === 'ping_end' && e.slot === g1.slot && e.why === 'expired'),
    'ping never expired',
  );
});

test('a firefly upgrading in a kiln can be hit', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(10, 2, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'matriarch' },
  ]);
  const s = createState(w, slots, 10);
  const g = s.players.find((p) => p.team === 0 && p.role === 'glimmer')!,
    q = s.players.find((p) => p.team === 1 && p.role === 'matriarch')!;
  for (const p of s.players)
    if (p !== g && p !== q) {
      p.alive = false;
      p.respawn = 9999;
    }
  const ki = s.kilns.findIndex((k) => k.type === 'lance');
  s.kilns[ki].owner = 0;
  g.shield = 0;
  q.shield = 0;
  g.carrying = true;
  g.x = s.kilns[ki].x;
  g.y = s.kilns[ki].y;
  const m = new Array(slots.length).fill(0);
  m[g.slot] = B.U;
  step(s, m, w);
  assert.ok(g.kiln >= 0, 'did not enter the kiln');
  // the Matriarch dives down onto the kiln
  q.x = g.x;
  q.y = g.y - 80 * 256;
  q.vy = 0;
  const ev = [];
  for (let i = 0; i < 20 && g.alive; i++) {
    const mm = new Array(slots.length).fill(0);
    if (i === 0) mm[q.slot] = B.D | B.ACT;
    ev.push(...step(s, mm, w));
  }
  assert.ok(
    ev.some((e) => e.e === 'kill' && e.victim === g.slot),
    'an upgrading firefly could not be hit',
  );
  assert.equal(g.kiln, -1);
  assert.equal(g.form, 'glimmer');
});

test('vertical wrap: a Glimmer falls through the gap in the floor and lands at the top', () => {
  const w = makeWorld('rootfall');
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ]);
  const p = s.players[0];
  s.beetle.x = 300 * 256; // out of the way, or the Glimmer just boards it
  const gap = w.map.tiles[w.map.height - 1].indexOf('.');
  assert.ok(gap > 0, 'rootfall has a gap in the floor');
  p.x = (gap * 40 + 40) * 256;
  p.y = 900 * 256;
  p.vy = 0;
  p.onGround = false;
  let wrapped = false,
    prevY = p.y;
  for (let t = 0; t < 240 && !(wrapped && p.onGround); t++) {
    step(s, [0, 0], w);
    if (p.y < prevY - 500 * 256) wrapped = true;
    prevY = p.y;
  }
  assert.ok(wrapped, 'came back in at the top');
  assert.ok(p.onGround && p.y < 400 * 256, `landed high up (y ${p.y / 256})`);
  // and maps that do not wrap keep a solid ceiling
  const h = makeWorld('hollow_oak'),
    hs = createState(h, [
      { team: 0, role: 'matriarch' },
      { team: 1, role: 'glimmer' },
    ]);
  hs.players[0].y = 40 * 256;
  for (let t = 0; t < 60; t++) step(hs, [B.JUMP, 0], h);
  assert.ok(hs.players[0].y >= 30 * 256 && hs.players[0].y < 200 * 256, 'no wrap on Hollow Oak');
});

test('mushroom caps throw walkers high, and bots plan routes that use them', async () => {
  const w = makeWorld('toadstool_ring');
  const s = createState(w, [
    { team: 0, role: 'glimmer' },
    { team: 1, role: 'glimmer' },
  ]);
  const p = s.players[0];
  s.beetle.x = 300 * 256;
  const col = w.map.tiles[w.map.height - 1].indexOf('^');
  p.x = (col * 40 + 20) * 256;
  p.y = 1000 * 256;
  p.vy = 0;
  p.onGround = false;
  let top = p.y,
    evs = 0;
  for (let t = 0; t < 90; t++) {
    evs += step(s, [0, 0], w).filter((e) => e.e === 'bounce').length;
    top = Math.min(top, p.y);
  }
  assert.ok(evs >= 1, 'bounce event');
  assert.ok(1040 * 256 - top > 250 * 256, `bounced ${(1040 * 256 - top) / 256} px, more than a jump`);
  const { navsFor, nodeFor, route } = await import('../src/ai/nav');
  const nav = navsFor(w).glimmer;
  // from the floor beside the middle mushroom straight up to the middle moonstone branch: only a bounce does it
  const from = nodeFor(nav, (col * 40 - 60) * 256, 1040 * 256),
    to = nodeFor(nav, 960 * 256, 720 * 256);
  const r = route(nav, from, to);
  assert.ok(r.edge && r.cost < 200, `route via the mushroom (cost ${r.cost})`);
});

test('flyers do not get pinned under the lip of a wall (Hollow Oak trunk)', async () => {
  const { Bot } = await import('../src/ai/bot');
  const w = makeWorld('hollow_oak');
  // right under the trunk's right wall, the spot where flyers used to bounce between the wall and the hollow
  for (const form of ['matriarch', 'lance'] as const)
    for (const x of [1160, 1196, 756, 762]) {
      const s = createState(w, [
        { team: 0, role: form === 'matriarch' ? 'matriarch' : 'glimmer' },
        { team: 1, role: 'matriarch' },
      ]);
      const p = s.players[0];
      p.form = form;
      p.x = x * 256;
      p.y = 830 * 256;
      p.vy = 0;
      s.players[1].alive = false;
      s.players[1].respawn = 99999;
      const bot = new Bot(0, 'harrier', 'gold', 1);
      let reached = -1;
      for (let t = 0; t < 600; t++) {
        bot.goal = {
          k: form === 'matriarch' ? 'claim' : 'stone',
          x: 960 * 256,
          y: 240 * 256,
          target: -1,
          score: 1,
        };
        (bot as unknown as { think: number }).think = 99;
        const m = form === 'matriarch' ? bot['matriarchAct'](s, w, p) : bot['emberAct'](s, w, p);
        step(s, [m, 0], w);
        if (Math.abs(wdx(p.x, 960 * 256)) < 60 * 256 && Math.abs(p.y - 240 * 256) < 60 * 256) {
          reached = t;
          break;
        }
      }
      assert.ok(
        reached >= 0,
        `${form} from x ${x} never reached the top moonstone (stuck at ${p.x / 256},${p.y / 256})`,
      );
    }
});

test('Embers attack in 8 directions: a Lance thrust and a Flare bolt hit along every held direction', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(4, 2, []);
  const dirs: [number, number, number][] = [
    [B.R, 1, 0],
    [B.L, -1, 0],
    [B.U, 0, -1],
    [B.D, 0, 1],
    [B.R | B.U, 1, -1],
    [B.R | B.D, 1, 1],
    [B.L | B.U, -1, -1],
    [B.L | B.D, -1, 1],
  ];
  for (const form of ['lance', 'flare'] as const)
    for (const [mask, ax, ay] of dirs) {
      const s = createState(w, slots, 7);
      const me = s.players.find((p) => p.team === 0)!,
        foe = s.players.find((p) => p.team === 1)!;
      for (const p of s.players)
        if (p !== me && p !== foe) {
          p.alive = false;
          p.respawn = 0;
        }
      me.form = form;
      me.shield = 0;
      foe.shield = 0;
      // the foe sits along the aim line, centre to centre, a little past the Lance's reach for a Flare
      // (in open air above the centre branch: branches stop bolts)
      const d = form === 'lance' ? 40 : 120;
      me.x = 960 * 256;
      me.y = 200 * 256;
      foe.x = me.x + ax * d * 256;
      foe.y = me.y + ay * d * 256 + ((26 - 22) / 2) * 256;
      let killed = false;
      for (let i = 0; i < 40 && !killed; i++) {
        const m = new Array(slots.length).fill(0);
        m[me.slot] = i === 0 ? mask | B.ACT : 0;
        me.y = 200 * 256;
        me.vy = 0;
        foe.vy = 0;
        foe.vx = 0; // hold both still in the air
        for (const e of step(s, m, w)) if (e.e === 'kill' && e.victim === foe.slot) killed = true;
      }
      assert.ok(killed, `${form} aimed ${ax},${ay} did not hit`);
      // and the opposite side is safe
      const s2 = createState(w, slots, 7);
      const me2 = s2.players.find((p) => p.team === 0)!,
        foe2 = s2.players.find((p) => p.team === 1)!;
      for (const p of s2.players)
        if (p !== me2 && p !== foe2) {
          p.alive = false;
          p.respawn = 0;
        }
      me2.form = form;
      me2.shield = 0;
      foe2.shield = 0;
      me2.x = 960 * 256;
      me2.y = 200 * 256;
      foe2.x = me2.x - ax * d * 256;
      foe2.y = me2.y - ay * d * 256;
      let hit2 = false;
      for (let i = 0; i < 40; i++) {
        const m = new Array(slots.length).fill(0);
        m[me2.slot] = i === 0 ? mask | B.ACT : 0;
        me2.y = 200 * 256;
        me2.vy = 0;
        foe2.vy = 0;
        foe2.vx = 0;
        for (const e of step(s2, m, w)) if (e.e === 'kill' && e.victim === foe2.slot) hit2 = true;
      }
      assert.ok(!hit2, `${form} aimed ${ax},${ay} hit behind itself`);
    }
});

test('branches and stone stop Flare bolts', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(4, 2, []);
  const s = createState(w, slots, 7);
  const me = s.players.find((p) => p.team === 0)!,
    foe = s.players.find((p) => p.team === 1)!;
  for (const p of s.players)
    if (p !== me && p !== foe) {
      p.alive = false;
      p.respawn = 0;
    }
  me.form = 'flare';
  me.shield = 0;
  foe.shield = 0;
  // Night Garden: the long centre branch (row 8) lies between a Flare below it and a foe above it
  me.x = 960 * 256;
  me.y = 380 * 256;
  foe.x = me.x;
  foe.y = me.y - 120 * 256;
  let killed = false;
  for (let i = 0; i < 40; i++) {
    const m = new Array(slots.length).fill(0);
    m[me.slot] = i === 0 ? B.U | B.ACT : 0;
    me.y = 380 * 256;
    me.vy = 0;
    foe.y = 260 * 256;
    foe.vy = 0;
    foe.vx = 0;
    for (const e of step(s, m, w)) if (e.e === 'kill' && e.victim === foe.slot) killed = true;
  }
  assert.ok(!killed, 'a bolt went through a branch');
  assert.equal(s.bolts.length, 0);
});

test('daybreak ends a stalled match: furthest ahead wins, dead even goes to overtime, then a seeded coin', () => {
  const w = makeWorld();
  const slots = [
    { team: 0, role: 'matriarch' },
    { team: 1, role: 'matriarch' },
  ] as const;
  const idle = [0, 0];
  const run = (setup: (s: ReturnType<typeof createState>) => void, until: number) => {
    const s = createState(
      w,
      slots.map((x) => ({ ...x })),
      3,
    );
    setup(s);
    s.tick = w.tun.daybreak - 1;
    const evs = [];
    while (s.winner < 0 && s.tick < until) evs.push(...step(s, idle, w));
    return { s, evs };
  };
  // ahead on the best race (snuff: dusk took a wick) wins at once
  const a = run((s) => {
    s.wicks[1]--;
  }, w.tun.daybreak + 10);
  assert.equal(a.s.winner, 0);
  assert.equal(a.s.winBy, 'daybreak');
  assert.equal(a.s.endTick, w.tun.daybreak);
  // tied best race: the second-best race decides (dawn has more seeds)
  const b = run((s) => {
    s.wicks[0]--;
    s.wicks[1]--;
    s.hearth[1] = 3;
  }, w.tun.daybreak + 10);
  assert.equal(b.s.winner, 1);
  assert.equal(b.s.endTick, w.tun.daybreak);
  // dead even: overtime, then pulling ahead wins
  const c = run(() => {}, w.tun.daybreak + 5);
  assert.equal(c.s.winner, -1);
  assert.ok(c.evs.some((e) => e.e === 'overtime'));
  c.s.hearth[0] = 1;
  const ev = step(c.s, idle, w);
  assert.equal(c.s.winner, 0);
  assert.deepEqual(
    ev.find((e) => e.e === 'win'),
    { e: 'win', tick: c.s.tick, team: 'dusk', by: 'daybreak', overtime: true },
  );
  // still dead even when overtime runs out: a coin decides, and the match ends
  const d = run(() => {}, w.tun.daybreak + w.tun.overtime + 10);
  assert.ok(d.s.winner >= 0);
  assert.equal(d.s.endTick, w.tun.daybreak + w.tun.overtime);
  assert.ok(d.evs.some((e) => e.e === 'win' && e.coin === true));
});

test('flyers climb on Up, float when the stick is neutral, and drop fast on Down', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(3, 2, [{ team: 0, role: 'matriarch' }]);
  const s = createState(w, slots, 3);
  const me = s.players.findIndex((p) => p.team === 0 && p.role === 'matriarch');
  const masks = new Array(slots.length).fill(0);
  masks[me] = B.U;
  const y0 = s.players[me].y;
  for (let i = 0; i < 90; i++) step(s, masks, w);
  const y1 = s.players[me].y;
  assert.ok(y1 < y0 - 60 * 256, 'holding Up did not climb');
  masks[me] = 0;
  for (let i = 0; i < 40; i++) step(s, masks, w);
  assert.ok(s.players[me].vy <= w.tun.mFloat, `neutral fell at ${s.players[me].vy / 256} px/tick`);
  masks[me] = B.D;
  for (let i = 0; i < 6; i++) step(s, masks, w);
  assert.ok(s.players[me].vy > w.tun.mFloat * 2.5, 'Down did not drop fast');
});

test('aim bits pick the attack direction, so a Flare can shoot behind itself while flying forward', async () => {
  const { lineup } = await import('../src/net/match');
  const w = makeWorld();
  const slots = lineup(3, 2, [{ team: 0, role: 'glimmer' }]);
  const s = createState(w, slots, 3);
  const me = s.players.findIndex((p) => p.team === 0 && p.role === 'glimmer');
  s.players[me].form = 'flare';
  const masks = new Array(slots.length).fill(0);
  masks[me] = B.R | B.U;
  for (let i = 0; i < 30; i++) step(s, masks, w);
  masks[me] = B.R | B.AL | B.AU | B.ACT;
  const ev = step(s, masks, w).find((e) => e.e === 'shot' && e.slot === me);
  assert.ok(ev, 'no shot');
  assert.deepEqual([ev.ax, ev.ay], [-1, -1]);
  assert.ok(s.players[me].vx > 0, 'aiming changed the movement');
  const b = s.bolts.find((x) => x.owner === me)!;
  assert.ok(b.vx < 0 && b.vy < 0, 'bolt went the wrong way');
});

test('no kiln, moonstone or pod sits on a surface only one exact jump reaches (people need slack, bots do not)', async () => {
  const { MAPS, fp } = await import('../src/sim/world');
  const { buildNav, nodeNear } = await import('../src/ai/nav');
  for (const id of Object.keys(MAPS)) {
    const w = makeWorld(id),
      nav = buildNav(w, 'carry');
    for (const o of w.map.objects.filter((x) => ['kiln', 'moonstone', 'seedpod'].includes(x.type))) {
      const to = nodeNear(nav, fp(o.x), fp(o.y));
      assert.ok(to >= 0, `${id}: ${o.id} is not on a surface`);
      // its surface: the run of standable tiles on its row
      const seg = new Set<number>([to]),
        t = nav.nodes[to];
      for (const dir of [-1, 1])
        for (let c = t.col + dir; Math.abs(c - t.col) < 48; c += dir) {
          const n = nav.index.get(t.row * 1000 + ((c + 48) % 48));
          if (n === undefined) break;
          seg.add(n);
        }
      const ways = nav.nodes
        .filter((n) => !seg.has(n.id))
        .reduce((k, n) => k + n.edges.filter((e) => seg.has(e.to)).length, 0);
      assert.ok(
        ways >= (o.type === 'kiln' ? 4 : 2),
        `${id}: only ${ways} way(s) onto the surface of ${o.id}`,
      );
    }
  }
});
