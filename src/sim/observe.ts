// Compact text observation for LLM agents (AGENTS.md §5): one char per 40px tile, ~2 KB.
import { State, TEAM, progress, isDark, socketsFor, holdFor } from './sim';
import { World, TILE, FP, fdiv } from './world';

const FORM_CH: Record<string, string> = {
  matriarch: 'm',
  glimmer: 'g',
  gossamer: 's',
  lance: 'l',
  flare: 'f',
};

export function observeAscii(s: State, w: World): string {
  const g = w.map.tiles.map((r) => r.split(''));
  const put = (xfp: number, yfp: number, ch: string) => {
    const c = fdiv(xfp, TILE),
      r = Math.max(0, fdiv(yfp - 1, TILE));
    if (g[r] && c >= 0 && c < g[r].length) g[r][c] = ch;
  };
  s.pods.forEach((p) => put(p.x, p.y, p.seeds > 0 ? String(p.seeds) : 'o'));
  s.kilns.forEach((k) => put(k.x, k.y, k.owner === 0 ? 'k' : k.owner === 1 ? 'K' : 'x'));
  s.stones.forEach((k) => put(k.x, k.y, k.owner === 0 ? 'c' : k.owner === 1 ? 'C' : 'O'));
  w.hearths.forEach((h, i) => put(h.x, h.y, i === 0 ? 'h' : 'H'));
  s.loose.forEach((sd) => put(sd.x, sd.y, '*'));
  put(s.beetle.x, 1040 * FP, 'B');
  s.bolts.forEach((b) => put(b.x, b.y + FP, b.team === 0 ? '~' : '='));
  for (const p of s.players) {
    if (!p.alive) continue;
    const ch = FORM_CH[p.form];
    put(p.x, p.y, p.team === 0 ? ch : ch.toUpperCase());
  }
  const pr = progress(s, w);
  const secs = Math.floor(s.tick / 60);
  const lines = [
    `tick ${s.tick} (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')})${isDark(s, w) ? ' dark' : ''}${s.winner < 0 && s.tick >= w.tun.daybreak ? ' OVERTIME' : s.winner < 0 && s.tick >= w.tun.moonsetStart ? ' moonset' : ''}${s.winner >= 0 ? ` WINNER ${TEAM[s.winner]} by ${s.winBy}` : ''}`,
    ...[0, 1].map(
      (t) =>
        `${TEAM[t].padEnd(4)} wicks ${s.wicks[t]} hearth ${s.hearth[t]}/${socketsFor(w, s.players, t)} stones ${s.stones.filter((x) => x.owner === t).length}/3 beetle ${(pr[t].procession * 100).toFixed(0)}%${s.cTeam === t ? ` constellation ${s.cT}/${holdFor(w, s.players, t)}` : ''}`,
    ),
    `beetle rider ${s.beetle.rider}${s.beetle.tugBy >= 0 ? ` tug by ${s.beetle.tugBy} (${s.beetle.tugT})` : ''}`,
    ...s.players.map(
      (p) =>
        `slot ${p.slot} ${TEAM[p.team]} ${p.form}${p.alive ? ` @${Math.round(p.x / FP)},${Math.round(p.y / FP)}` : ` dead(${p.respawn})`}${p.swift ? ' swift' : ''}${p.carrying ? ' carrying' : ''}${p.riding ? ' riding' : ''}${p.kiln >= 0 ? ' in-kiln' : ''}${p.ping > 0 ? ` pinging-matriarch(${p.ping})` : ''}`,
    ),
  ];
  return (
    g.map((r) => r.join('')).join('\n') +
    '\n' +
    lines.join('\n') +
    '\nlegend: # stone = branch ^ mushroom (bounces you up)' +
    (w.map.wrapY ? ', gaps in the floor wrap to the top' : '') +
    ' | dusk lowercase / dawn uppercase  m matriarch g glimmer s gossamer l lance f flare | h/H hearth k/K/x kiln c/C/O moonstone 0-3 pod seeds * loose seed B beetle'
  );
}
