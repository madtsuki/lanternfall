// End-of-match awards, derived from a match log's events only (so they work for local, online and replayed matches,
// and an agent can compute them from any log). Every player can get at most one award; MVP goes first.
import type { LogLine, SlotSpec } from '../net/match';

export interface PlayerStats {
  slot: number;
  team: number;
  takedowns: number;
  queenTakedowns: number;
  deaths: number;
  deposits: number;
  stones: number;
  rideTicks: number;
  tugs: number;
  upgrades: number;
  claims: number;
  score: number;
}
export interface Award {
  slot: number;
  title: string;
  why: string;
  icon: string;
}

export function playerStats(log: LogLine[], slots: SlotSpec[]): PlayerStats[] {
  const st: PlayerStats[] = slots.map((s, slot) => ({
    slot,
    team: s.team,
    takedowns: 0,
    queenTakedowns: 0,
    deaths: 0,
    deposits: 0,
    stones: 0,
    rideTicks: 0,
    tugs: 0,
    upgrades: 0,
    claims: 0,
    score: 0,
  }));
  const riding = new Map<number, number>(); // slot -> tick it boarded
  let end = 0;
  const off = (slot: number, tick: number) => {
    const t = riding.get(slot);
    if (t !== undefined) {
      st[slot].rideTicks += tick - t;
      riding.delete(slot);
    }
  };
  for (const l of log) {
    if (l.t === 'end') end = l.tick;
    if (l.t !== 'ev') continue;
    const e = l as Record<string, unknown> & { tick: number };
    const slot = e.slot as number;
    switch (e.e) {
      case 'kill': {
        const v = e.victim as number,
          by = e.by as number;
        st[v].deaths++;
        off(v, e.tick);
        if (by >= 0 && by !== v && st[by]) {
          st[by].takedowns++;
          if (e.form === 'matriarch') st[by].queenTakedowns++;
          if (e.cause === 'tug') st[by].tugs++;
        }
        break;
      }
      case 'deposit':
        st[slot].deposits++;
        break;
      case 'stone_lit':
        for (const s of (e.slots as number[] | undefined) ?? []) if (st[s]) st[s].stones++;
        break;
      case 'beetle_mount':
        riding.set(slot, e.tick);
        break;
      case 'dismount':
        off(slot, e.tick);
        break;
      case 'transform':
        st[slot].upgrades++;
        break;
      case 'kiln_claimed':
        st[slot].claims++;
        break;
    }
  }
  for (const s of riding.keys()) off(s, end);
  for (const s of st) s.score = scoreParts(s).reduce((a, p) => a + p.pts, 0);
  return st;
}

/** what the MVP score is made of, biggest first (zeros left out): the end screen spells it out so "points" means something */
export function scoreParts(s: PlayerStats): { what: string; pts: number }[] {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const ride = Math.floor(s.rideTicks / 300); // a point per 5 s riding the beetle
  return [
    { what: n(s.takedowns, 'takedown', 'takedowns'), pts: s.takedowns * 2 },
    { what: n(s.queenTakedowns, 'Matriarch snuffed', 'Matriarchs snuffed'), pts: s.queenTakedowns * 5 },
    { what: n(s.deposits, 'seed home', 'seeds home'), pts: s.deposits * 3 },
    { what: n(s.stones, 'moonstone lit', 'moonstones lit'), pts: s.stones * 4 },
    { what: `${ride * 5} s riding`, pts: ride },
    { what: n(s.tugs, 'rider tugged off', 'riders tugged off'), pts: s.tugs * 2 },
    { what: n(s.upgrades, 'upgrade', 'upgrades'), pts: s.upgrades },
  ]
    .filter((p) => p.pts > 0)
    .sort((a, b) => b.pts - a.pts);
}

/** awards for the end screen: the winning team's MVP first, then one fun award per player where they earned it */
export function awards(log: LogLine[], slots: SlotSpec[], winner: number): Award[] {
  const st = playerStats(log, slots);
  const out: Award[] = [];
  const taken = new Set<number>();
  const give = (
    title: string,
    icon: string,
    pool: PlayerStats[],
    val: (s: PlayerStats) => number,
    min: number,
    why: (v: number, s: PlayerStats) => string,
  ) => {
    const best = pool
      .filter((s) => !taken.has(s.slot) && val(s) >= min)
      .sort((a, b) => val(b) - val(a) || a.slot - b.slot)[0];
    if (!best) return;
    taken.add(best.slot);
    out.push({ slot: best.slot, title, icon, why: why(val(best), best) });
  };
  const winners = st.filter((s) => s.team === winner);
  give(
    'MVP',
    '⭐',
    winners.length ? winners : st,
    (s) => s.score,
    1,
    (v, s) =>
      `${v} points: ${scoreParts(s)
        .map((p) => `${p.what} +${p.pts}`)
        .join(' · ')}`,
  );
  give(
    'Giant Slayer',
    '⚔️',
    st.filter((s) => slots[s.slot].role !== 'matriarch'),
    (s) => s.queenTakedowns,
    1,
    (v) => `snuffed ${v} wick${v === 1 ? '' : 's'}`,
  );
  give(
    'Seed Courier',
    '🌱',
    st,
    (s) => s.deposits,
    3,
    (v) => `${v} seeds home`,
  );
  give(
    'Lamplighter',
    '🌙',
    st,
    (s) => s.stones,
    2,
    (v) => `lit ${v} moonstones`,
  );
  give(
    'Beetle Jockey',
    '🪲',
    st,
    (s) => s.rideTicks,
    600,
    (v) => `${Math.round(v / 60)} s in the saddle`,
  );
  give(
    'Hunter',
    '🏹',
    st,
    (s) => s.takedowns,
    4,
    (v) => `${v} takedowns`,
  );
  give(
    'Tug Champion',
    '🪢',
    st,
    (s) => s.tugs,
    1,
    (v) => `pulled ${v} rider${v === 1 ? '' : 's'} off`,
  );
  give(
    'Forgemaster',
    '🔨',
    st,
    (s) => s.upgrades,
    2,
    (v) => `${v} upgrades`,
  );
  give(
    'Kiln Keeper',
    '🏮',
    st,
    (s) => s.claims,
    3,
    (v) => `claimed ${v} kilns`,
  );
  give(
    'Survivor',
    '🛡️',
    st.filter((s) => slots[s.slot].role !== 'matriarch'),
    (s) => (s.deaths === 0 ? 1 : 0),
    1,
    () => 'never taken out',
  );
  return out;
}
