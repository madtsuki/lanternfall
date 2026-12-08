// Reachability probe: which standable surfaces (and objects) a walker can't reach from its spawn, and how many ways
// lead onto each kiln's surface. npx tsx tools/dev/probe-reach.ts [map...]
import { makeWorld, MAPS, fp, TILE } from '../../src/sim/world';
import { buildNav, nodeNear, nodeFor, Nav } from '../../src/ai/nav';
const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MAPS);
const reach = (nav: Nav, from: number) => {
  const seen = new Set([from]),
    q = [from];
  while (q.length) {
    const u = q.pop()!;
    for (const e of nav.nodes[u].edges)
      if (!seen.has(e.to)) {
        seen.add(e.to);
        q.push(e.to);
      }
  }
  return seen;
};
for (const id of ids) {
  const w = makeWorld(id),
    m = w.map;
  for (const kind of ['glimmer', 'carry'] as const) {
    const nav = buildNav(w, kind);
    const sp = m.spawns.dusk.glimmers[0];
    const from = nodeNear(nav, fp(sp[0]), fp(sp[1]));
    const r = reach(nav, from);
    // surfaces as runs of nodes on one row
    const miss = nav.nodes.filter((n) => !r.has(n.id));
    const rows = new Map<number, number[]>();
    for (const n of miss) rows.set(n.row, [...(rows.get(n.row) ?? []), n.col]);
    console.log(
      `${id} ${kind}: ${miss.length}/${nav.nodes.length} surface tiles unreachable from dusk spawn`,
      [...rows].map(([row, cols]) => `row ${row}: cols ${cols.join(',')}`).join(' | '),
    );
    if (kind === 'carry')
      for (const o of m.objects.filter((o) => ['kiln', 'moonstone', 'seedpod'].includes(o.type))) {
        const to = nodeNear(nav, fp(o.x), fp(o.y));
        // the surface the object stands on: the run of standable tiles on its row around it
        const seg = new Set<number>();
        if (to >= 0) {
          const t = nav.nodes[to];
          for (const dir of [-1, 1])
            for (let c = t.col; ; c += dir) {
              const id = nav.index.get(t.row * 1000 + ((c + 48) % 48));
              if (id === undefined || (seg.has(id) && c !== t.col)) break;
              seg.add(id);
              if (seg.size > 48) break;
            }
        }
        const ways = nav.nodes
          .filter((n) => !seg.has(n.id))
          .flatMap((n) => n.edges.filter((e) => seg.has(e.to)));
        console.log(
          `   ${id} ${o.id} at ${o.x},${o.y}: node ${to}, ${r.has(to) ? 'reachable' : 'UNREACHABLE'}, ${ways.length} ways onto its surface`,
        );
      }
  }
}
