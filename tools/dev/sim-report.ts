// Summarise sim-batch output: npx tsx tools/dev/sim-report.ts <dir-or-files...>
import fs from 'node:fs';
import path from 'node:path';
import { median as sampleMedian } from 'simple-statistics';

const files = process.argv.slice(2).flatMap((p) =>
  fs.statSync(p).isDirectory()
    ? fs
        .readdirSync(p)
        .filter((f) => f.endsWith('.ndjson'))
        .map((f) => path.join(p, f))
    : [p],
);
type R = {
  ride: Record<string, number>;
  map: string;
  size: number;
  chaos: boolean;
  winner: number;
  by: string;
  sec: number;
  leader120: number;
  firstBlood: number;
  kills: Record<string, number>;
  evc: Record<string, number>;
  stuck: { i: number; form: string; bot: string; s: number }[];
  issues: string[];
  dry?: number[];
  seed: number;
  fin: number[][];
  hearth: number[];
  wicks: number[];
};
const rows: R[] = files.flatMap((f) =>
  fs
    .readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l)),
);
/** NaN for no samples */
const median = (samples: number[]) => (samples.length > 0 ? sampleMedian(samples) : NaN);
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');

function summary(label: string, rs: R[]) {
  if (!rs.length) return;
  const by: Record<string, number> = {};
  for (const r of rs) by[r.by] = (by[r.by] ?? 0) + 1;
  const cb = rs.filter((r) => r.leader120 >= 0 && r.winner >= 0),
    fb = rs.filter((r) => r.firstBlood >= 0 && r.winner >= 0);
  const dusk = rs.filter((r) => r.winner === 0).length,
    dawn = rs.filter((r) => r.winner === 1).length;
  console.log(
    `${label.padEnd(22)} n${String(rs.length).padStart(4)}  ${['snuff', 'harvest', 'procession', 'constellation', 'timeout'].map((k) => `${k.slice(0, 5)} ${pct(by[k] ?? 0, rs.length).padStart(4)}`).join(' ')}  med ${median(rs.map((r) => r.sec))}s  cb ${pct(cb.filter((r) => r.winner !== r.leader120).length, cb.length)}  fb ${pct(fb.filter((r) => r.winner === r.firstBlood).length, fb.length)}  dusk/dawn ${dusk}/${dawn}`,
  );
}
const normal = rows.filter((r) => !r.chaos),
  chaos = rows.filter((r) => r.chaos);
summary('ALL normal', normal);
for (const size of [2, 3, 4, 5])
  summary(
    `size ${size}`,
    normal.filter((r) => r.size === size),
  );
for (const map of [...new Set(rows.map((r) => r.map))])
  summary(
    `map ${map}`,
    normal.filter((r) => r.map === map),
  );
for (const size of [2, 3, 4, 5])
  for (const map of [...new Set(rows.map((r) => r.map))])
    summary(
      `${size} ${map}`,
      normal.filter((r) => r.map === map && r.size === size),
    );
summary('chaos', chaos);
{
  const d = normal.filter((r) => r.dry);
  if (d.length)
    console.log(
      'time a team half has no seed: ' +
        [2, 3, 4, 5]
          .map((z) => {
            const rs = d.filter((r) => r.size === z);
            return rs.length
              ? `${z}v${z} ${Math.round((100 * rs.reduce((a, r) => a + r.dry![0] + r.dry![1], 0)) / (2 * rs.length))}%`
              : '';
          })
          .filter(Boolean)
          .join(', '),
    );
}
console.log(
  'median seconds by win: ' +
    ['snuff', 'harvest', 'procession', 'constellation']
      .map((k) => `${k} ${median(normal.filter((r) => r.by === k).map((r) => r.sec))}`)
      .join(', '),
);
for (const size of [2, 3, 4, 5])
  console.log(
    `  size ${size}: ` +
      ['snuff', 'harvest', 'procession', 'constellation']
        .map((k) => `${k} ${median(normal.filter((r) => r.size === size && r.by === k).map((r) => r.sec))}`)
        .join(', '),
  );

const avg = (rs: R[], f: (r: R) => number) =>
  (rs.reduce((a, r) => a + f(r), 0) / Math.max(1, rs.length)).toFixed(1);
console.log('\nper-match event averages (normal):');
const evk = [...new Set(normal.flatMap((r) => Object.keys(r.evc)))].sort();
console.log('  ' + evk.map((k) => `${k} ${avg(normal, (r) => r.evc[k] ?? 0)}`).join(', '));
const kk = [...new Set(normal.flatMap((r) => Object.keys(r.kills)))].sort();
console.log('kills: ' + kk.map((k) => `${k} ${avg(normal, (r) => r.kills[k] ?? 0)}`).join(', '));

for (const size of [2, 3, 4, 5]) {
  const rs = normal.filter((r) => r.size === size);
  console.log(
    `size ${size}: ride s/match ` +
      ['glimmer', 'gossamer', 'lance', 'flare']
        .map((f) => `${f} ${avg(rs, (r) => (r.ride?.[f] ?? 0) / 60)}`)
        .join(' ') +
      ` | matriarch deaths ` +
      Object.keys(rs[0]?.kills ?? {})
        .concat(['matriarch by dive', 'matriarch by lance', 'matriarch by flare'])
        .filter((k, i, a) => k.startsWith('matriarch') && a.indexOf(k) === i)
        .map((k) => `${k.slice(13)} ${avg(rs, (r) => r.kills[k] ?? 0)}`)
        .join(' ') +
      ` | transform ${avg(rs, (r) => r.evc.transform ?? 0)} kills ${avg(rs, (r) => r.evc.kill ?? 0)} deposits ${avg(rs, (r) => r.evc.deposit ?? 0)}`,
  );
}
const iss = rows.filter((r) => r.issues.length);
console.log(`\nmatches with issues: ${iss.length}`);
for (const r of iss.slice(0, 15))
  console.log(`  ${r.map} ${r.size} seed ${r.seed} chaos ${r.chaos}: ${r.issues.slice(0, 3).join(' ; ')}`);
const st: Record<string, number> = {};
for (const r of normal)
  for (const s of r.stuck) {
    const k = `${r.map} ${s.form} ${s.bot}`;
    st[k] = (st[k] ?? 0) + 1;
  }
console.log(`\nbots motionless >= 20 s (normal), by map/form/bot:`);
for (const [k, v] of Object.entries(st)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 20))
  console.log(`  ${v}  ${k}`);
console.log(
  `timeouts: ${rows
    .filter((r) => r.by === 'timeout')
    .map((r) => `${r.map}/${r.size}/${r.seed}${r.chaos ? 'c' : ''}`)
    .join(' ')}`,
);
