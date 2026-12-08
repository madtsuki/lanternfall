// Bot behaviour probe: do fireflies on an objective fight back, do Matriarchs play their wicks and their team.
// npx tsx tools/dev/probe-bots.ts [games] [seed]   (games cycle 2v2..5v5 over every map)
import { Match, lineup } from '../../src/net/match';
import { raceLeader } from '../../src/sim/sim';
import { wdx as wdx2 } from '../../src/sim/world';
const games = Number(process.argv[2] ?? 60),
  seed0 = Number(process.argv[3] ?? 900);
const maps = ['night_garden', 'hollow_oak', 'firefly_steps', 'rootfall', 'toadstool_ring'];
const c: Record<string, number> = {};
const add = (k: string, v = 1) => {
  c[k] = (c[k] ?? 0) + v;
};
const win: Record<string, number> = {};
const lens: number[] = [];
let behind = 0,
  comeback = 0;
for (let g = 0; g < games; g++) {
  const size = 2 + (g % 4),
    map = maps[Math.floor(g / 4) % maps.length];
  const m = Match.create(seed0 + g, lineup(seed0 + g, size), 'node', map);
  const s = m.s;
  let leaderAt2 = -1;
  const lastKillOf = new Map<number, number>(); // victim slot -> killer slot, tick
  const killedMate: { killer: number; tick: number; team: number }[] = [];
  while (s.winner < 0 && s.tick < 60 * 60 * 9) {
    const intents = m.bots.map((b) => b?.intent ?? '');
    const onStone = s.players.map(
      (p) =>
        p.alive &&
        p.form !== 'matriarch' &&
        s.stones.some((st) => Math.abs(wdx2(p.x, st.x)) < 28 * 256 && Math.abs(p.y - st.y) < 30 * 256),
    );
    const wicks = [s.wicks[0], s.wicks[1]];
    const ev = m.tick();
    if (s.tick === 7200) leaderAt2 = raceLeader(s, m.w);
    for (const e of ev) {
      if (e.e !== 'kill') continue;
      const v = e.victim as number,
        k = e.by as number,
        kp = s.players[k],
        vp = s.players[v];
      if (!kp || kp.team === vp.team) continue;
      add('kills');
      if (onStone[v]) add('stone holders taken out');
      if (onStone[k]) add('kills by a firefly on a moonstone');
      if ((e.cause === 'lance' || e.cause === 'flare') && !intents[k].startsWith('hunt'))
        add('Ember kills while busy with something else');
      if (e.cause === 'lance' || e.cause === 'flare') add('Ember kills');
      if (vp.role === 'matriarch') {
        add(`wick lost to ${e.cause} while ${(intents[v] || 'human').split(':')[0]}`);
        if (e.cause !== 'dive') add(`  shooter was ${(intents[k] || 'human').split(':')[0]}`);
        add('wicks lost');
        if (wicks[vp.team] <= 2) add('wicks lost on her last 2');
      }
      if (
        kp.role === 'matriarch' &&
        killedMate.some((x) => x.killer === v && x.team === kp.team && s.tick - x.tick < 600)
      )
        add('Matriarch revenge kills (within 10 s)');
      if (vp.role !== 'matriarch') killedMate.push({ killer: k, tick: s.tick, team: vp.team });
      lastKillOf.set(v, k);
    }
  }
  win[s.winBy || 'none'] = (win[s.winBy || 'none'] ?? 0) + 1;
  lens.push(s.tick / 60);
  if (leaderAt2 >= 0 && s.winner >= 0) {
    behind++;
    if (s.winner !== leaderAt2) comeback++;
  }
}
lens.sort((a, b) => a - b);
console.log(
  `${games} games | wins ${Object.entries(win)
    .map(([k, v]) => `${k} ${Math.round((100 * v) / games)}%`)
    .join(
      ' ',
    )} | median ${Math.round(lens[lens.length >> 1])} s | comeback at 2:00 ${Math.round((100 * comeback) / Math.max(1, behind))}%`,
);
for (const [k, v] of Object.entries(c).sort()) console.log(`${(v / games).toFixed(2).padStart(7)}  ${k}`);
