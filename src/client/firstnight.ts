// "First Night": a guided first match. A real match on Night Garden against gentle bots, with one goal at a time in a
// card on screen and an arrow over where to go. Each step is ticked off by the domain event it teaches, so the guide
// never drifts from the rules (AGENTS.md §11: what a player notices is an event). Client-only; the match log is normal.
import type { Ev, State } from '../sim/sim';
import type { World } from '../sim/world';
import { binds, keyName } from './keys';

interface Step {
  id: string;
  title: string;
  text: () => string;
  done: (e: Ev, me: number) => boolean;
  target?: (s: State, w: World, me: number) => { x: number; y: number } | null;
}

const k = (a: 'left' | 'right' | 'down' | 'jump' | 'act') => binds[0][a].map(keyName).join(' or ');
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
    title: 'Move and jump',
    text: () =>
      `Walk with ${k('left')} / ${k('right')} (or the stick) and jump with ${k('jump')} (A on a gamepad). Hold Jump to jump higher.`,
    done: (e, me) => e.e === 'jump' && e.slot === me,
  },
  {
    id: 'seed',
    title: 'Grab a glowseed',
    text: () => 'Walk into a seed pod to pick up a glowing seed.',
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
    title: 'Bring it home',
    text: () => 'Carry the seed into your hearth and wait a moment. Fill the hearth to win (Harvest).',
    done: (e, me) => e.e === 'deposit' && e.slot === me,
    target: (s, w, me) => ({
      x: w.hearths[s.players[me].team].x / 256,
      y: w.hearths[s.players[me].team].y / 256 - 120,
    }),
  },
  {
    id: 'stone',
    title: 'Light a moonstone',
    text: () =>
      'Stand on a moonstone until it lights up for your team. Hold all three to win (Constellation).',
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
    title: 'Become an Ember',
    text: () =>
      'With a seed in hand, stand still at a kiln your Matriarch has claimed (it glows in your colour). You become a flying fighter.',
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
    title: 'Ride the beetle',
    text: () =>
      `Hold ${k('down')} on the big beetle to ride it toward your gate. Getting there wins (Procession).`,
    done: (e, me) => e.e === 'beetle_mount' && e.slot === me,
    target: (s) => ({ x: s.beetle.x / 256, y: 1040 - 140 }),
  },
  {
    id: 'win',
    title: 'Win the night',
    text: () => 'You know all four races now (the fourth: your Matriarch snuffs theirs). Any one wins. Go!',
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
    this.el.innerHTML = `<div class="flex items-center justify-between gap-2"><b class="font-display text-seed">First Night · ${this.step + 1} of ${STEPS.length}</b><span class="flex gap-1" aria-hidden="true">${STEPS.map((_, i) => `<i class="block size-[.6cqw] min-h-1.5 min-w-1.5 rounded-full ${i < this.step ? 'bg-seed' : i === this.step ? 'bg-ink' : 'bg-white/25'}"></i>`).join('')}</span></div>
      <b class="block font-display text-[1.25em] text-ink">${st.title}</b><span class="block text-ink/90">${st.text()}</span>`;
  }
  close() {
    this.el.hidden = true;
  }
}
