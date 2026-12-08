// How often a bot Matriarch's dive lands on a human who doesn't dodge (standing, or walking back and forth).
// npx tsx tools/dev/probe-dive.ts [games] [tier]
import { Match, lineup } from '../../src/net/match';
import { B } from '../../src/sim/sim';
import type { Tier } from '../../src/ai/bot';
const games = Number(process.argv[2] ?? 30),
  tier = (process.argv[3] ?? 'silver') as Tier;
for (const mode of ['still', 'pacing']) {
  let dives = 0,
    hits = 0,
    deaths = 0,
    alive = 0;
  for (let g = 0; g < games; g++) {
    const slots = lineup(500 + g, 2, [{ team: 1, role: 'glimmer' }], [tier, tier]);
    const human = slots.findIndex((x) => x.kind === 'human'),
      queen = slots.findIndex((x) => x.team === 0 && x.role === 'matriarch');
    const m = Match.create(500 + g, slots, 'node', ['night_garden', 'hollow_oak', 'rootfall'][g % 3]);
    let open = -1;
    while (m.s.winner < 0 && m.s.tick < 60 * 120) {
      const ev = m.tick((i) =>
        i !== human || mode === 'still' ? 0 : Math.floor(m.s.tick / 90) % 2 ? B.L : B.R,
      );
      if (m.s.players[human].alive) alive++;
      for (const e of ev) {
        if (e.e === 'kill' && e.victim === human && m.s.players[e.by as number].role === 'matriarch')
          deaths++;
        if (
          e.e === 'dive' &&
          e.slot === queen &&
          m.bots[queen]!.goal.target === human &&
          m.s.players[human].shield <= 0
        ) {
          dives++;
          open = m.s.tick + 20;
        }
        if (e.e === 'kill' && e.by === queen && e.victim === human && m.s.tick <= open) {
          hits++;
          open = -1;
        }
      }
    }
  }
  console.log(
    `${tier} vs ${mode} human: ${dives} dives, ${hits} kills, ${(hits / Math.max(1, dives)).toFixed(2)} kills per dive, ${(deaths / (alive / 3600)).toFixed(1)} deaths to her per minute alive`,
  );
}
