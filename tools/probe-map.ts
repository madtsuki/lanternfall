// Is every object on a map in use? Counts, over N bot games, pickups per pod, transforms per kiln, lights per moonstone,
// beetle mounts, deposits per team and stuck bots. npx tsx tools/probe-map.ts <map> [games]
import { runHeadless } from '../src/net/match';
import { makeWorld } from '../src/sim/world';
const map = process.argv[2] ?? 'night_garden',
  games = Number(process.argv[3] ?? 30);
const w = makeWorld(map);
const pods = new Array(w.map.objects.filter((o) => o.type === 'seedpod').length).fill(0);
const kilns: Record<string, number> = {},
  stones = [0, 0, 0],
  dep = [0, 0],
  claims: Record<string, number> = {};
let mounts = 0,
  ticks = 0;
for (let g = 0; g < games; g++) {
  const m = runHeadless(900 + g, 5, 60 * 60 * 8, ['silver', 'silver'], map);
  ticks += m.s.tick;
  for (const l of m.log) {
    if (l.t !== 'ev') continue;
    const e = l as unknown as Record<string, number | string>;
    if (e.e === 'seed_picked' && (e.pod as number) >= 0) pods[e.pod as number]++;
    if (e.e === 'kiln_enter') kilns[e.kiln as number] = (kilns[e.kiln as number] ?? 0) + 1;
    if (e.e === 'kiln_claimed') claims[e.kiln as number] = (claims[e.kiln as number] ?? 0) + 1;
    if (e.e === 'stone_lit') stones[e.stone as number]++;
    if (e.e === 'deposit') dep[e.team === 'dusk' ? 0 : 1]++;
    if (e.e === 'beetle_mount') mounts++;
  }
}
const per = (n: number) => (n / games).toFixed(1);
console.log(`${map}: ${games} games, avg ${(ticks / games / 60).toFixed(0)} s`);
console.log(
  'pods     ',
  w.map.objects
    .filter((o) => o.type === 'seedpod')
    .map((o, i) => `${o.id} ${per(pods[i])}`)
    .join('  '),
);
console.log(
  'kiln use ',
  Object.entries(kilns)
    .map(([k, v]) => `${k}:${per(v)}`)
    .join('  '),
  '| claims',
  Object.entries(claims)
    .map(([k, v]) => `${k}:${per(v)}`)
    .join(' '),
);
console.log(
  'stones   ',
  stones.map(per).join(' '),
  '| deposits dusk/dawn',
  per(dep[0]),
  per(dep[1]),
  '| mounts',
  per(mounts),
);
