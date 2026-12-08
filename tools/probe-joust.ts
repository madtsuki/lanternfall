// Matriarch dive vs a hovering Lance: who wins for each thrust timing (Q = Matriarch, L = Lance, - = no kill). npx tsx tools/probe-joust.ts
import { makeWorld } from '../src/sim/world';
import { createState, step, B } from '../src/sim/sim';
import { lineup } from '../src/net/match';
const w = makeWorld();
const slots = lineup(5, 2, [{ team: 0, role: 'matriarch' }]);
const out = (k: number, gap: number) => {
  const s = createState(w, slots, 5);
  const q = s.players.find((p) => p.team === 0 && p.role === 'matriarch')!,
    l = s.players.find((p) => p.team === 1 && p.role === 'glimmer')!;
  for (const p of [q, l]) {
    p.shield = 0;
    p.y = 300 * 256;
  }
  l.form = 'lance';
  q.x = 900 * 256;
  l.x = (900 + gap) * 256;
  q.facing = 1;
  l.facing = -1;
  for (let i = 0; i < 20; i++) {
    const m = new Array(slots.length).fill(0);
    m[q.slot] = i === 0 ? B.R | B.ACT : 0;
    m[l.slot] = i === k ? B.ACT : 0;
    l.y = 300 * 256;
    l.vy = 0;
    for (const e of step(s, m, w)) if (e.e === 'kill') return e.victim === q.slot ? 'L' : 'Q';
  }
  return '-';
};
for (const gap of [110, 140])
  console.log(`gap ${gap}: ` + Array.from({ length: 16 }, (_, k) => out(k, gap)).join(' '));
