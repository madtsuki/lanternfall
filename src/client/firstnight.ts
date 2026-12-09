// "First Night": a guided first match. A real match on Night Garden against gentle bots, with one goal at a time in a
// card on screen and an arrow over where to go. Each step is ticked off by the domain event it teaches, so the guide
// never drifts from the rules (AGENTS.md §11: what a player notices is an event). Client-only; the match log is normal.
import type { Ev, State } from '../sim/sim';
import type { World } from '../sim/world';
import { binds, keyName } from './keys';
import { t, tKey, tList } from './i18n';

type StepId = 'move' | 'seed' | 'deposit' | 'stone' | 'kiln' | 'beetle' | 'win';
interface Step {
  /** also names its text: `firstNight.<id>.title` and `.text` (data/strings) */
  id: StepId;
  /** values for the placeholders in its text (the keys this player has bound) */
  vars?: () => Record<string, string>;
  done: (e: Ev, me: number) => boolean;
  target?: (s: State, w: World, me: number) => { x: number; y: number } | null;
}

const k = (a: 'left' | 'right' | 'down' | 'jump' | 'act') => tList(binds[0][a].map(keyName), 'disjunction');
const nearest = <T extends { x: number; y: number }>(list: T[], s: State, me: number) => {
  const p = s.players[me];
  return (
    list
      .slice()
      .sort(
        (a, b) => Math.abs(a.x - p.x) + Math.abs(a.y - p.y) - Math.abs(b.x - p.x) - Math.abs(b.y - p.y),
      )[0] ?? null
  );
};
const at = (o: { x: number; y: number } | null) => o && { x: o.x / 256, y: o.y / 256 };

export const STEPS: Step[] = [
  {
    id: 'move',
    vars: () => ({ left: k('left'), right: k('right'), jump: k('jump') }),
    done: (e, me) => e.e === 'jump' && e.slot === me,
  },
  {
    id: 'seed',
    done: (e, me) => e.e === 'seed_picked' && e.slot === me,
    target: (s, _w, me) =>
      at(
        nearest(
          s.pods.filter((p) => p.seeds > 0),
          s,
          me,
        ),
      ),
  },
  {
    id: 'deposit',
    done: (e, me) => e.e === 'deposit' && e.slot === me,
    target: (s, w, me) => ({
      x: w.hearths[s.players[me].team].x / 256,
      y: w.hearths[s.players[me].team].y / 256 - 120,
    }),
  },
  {
    id: 'stone',
    done: (e, me) => e.e === 'stone_lit' && ((e.slots as number[] | undefined) ?? []).includes(me),
    target: (s, _w, me) =>
      at(
        nearest(
          s.stones.filter((st) => st.owner !== s.players[me].team),
          s,
          me,
        ),
      ),
  },
  {
    id: 'kiln',
    done: (e, me) => e.e === 'transform' && e.slot === me,
    target: (s, _w, me) =>
      at(
        nearest(
          s.kilns.filter((x) => x.owner === s.players[me].team),
          s,
          me,
        ) ?? nearest(s.kilns, s, me),
      ),
  },
  {
    id: 'beetle',
    vars: () => ({ down: k('down') }),
    done: (e, me) => e.e === 'beetle_mount' && e.slot === me,
    target: (s) => ({ x: s.beetle.x / 256, y: 1040 - 140 }),
  },
  {
    id: 'win',
    done: (e) => e.e === 'win',
  },
];

export class FirstNight {
  step = 0;
  constructor(
    private el: HTMLElement,
    readonly me: number,
    private onStep: (done: boolean) => void,
  ) {
    this.render();
  }
  get current() {
    return STEPS[this.step];
  }
  get finished() {
    return this.step >= STEPS.length;
  }
  events(ev: Ev[]) {
    for (const e of ev) {
      if (this.finished) return;
      if (this.current.done(e, this.me)) {
        this.step++;
        this.onStep(this.finished);
        this.render();
      }
    }
  }
  target(s: State, w: World) {
    return this.finished || !s.players[this.me].alive ? null : (this.current.target?.(s, w, this.me) ?? null);
  }
  render() {
    if (this.finished) {
      this.el.hidden = true;
      return;
    }
    const st = this.current;
    this.el.hidden = false;
    this.el.innerHTML = `<div class="flex items-center justify-between gap-2"><b class="font-display text-seed">${t('firstNight.progress', { step: this.step + 1, total: STEPS.length })}</b><span class="flex gap-1" aria-hidden="true">${STEPS.map((_, i) => `<i class="block size-[.6cqw] min-h-1.5 min-w-1.5 rounded-full ${i < this.step ? 'bg-seed' : i === this.step ? 'bg-ink' : 'bg-white/25'}"></i>`).join('')}</span></div>
      <b class="block font-display text-[1.25em] text-ink">${t(`firstNight.${st.id}.title`)}</b><span class="block text-ink/90">${tKey(`firstNight.${st.id}.text`, st.vars?.())}</span>`;
  }
  close() {
    this.el.hidden = true;
  }
}
