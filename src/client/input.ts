// Devices -> one InputMask per local player per tick (AGENTS.md §2).
import { B } from '../sim/sim';
import { t } from './i18n';
import { attachAttackStick, aimBits } from '../pad/aim-drag';

export type Device = 'kb1' | 'kb2' | 'kbAny' | 'pad0' | 'pad1' | 'pad2' | 'pad3' | 'touch';

import { maps } from './keys';

export class Input {
  private keys = new Set<string>();
  /** keys pressed since the last read, so a tap shorter than one tick still counts */
  private tapped = new Set<string>();
  private touch = 0;
  private touchAttack = 0;
  /** per gamepad: right-stick aim last tick, and a tick counter for hold-to-repeat */
  private rs = new Map<number, { aim: number; n: number }>();
  private rsNext = new Map<number, { aim: number; n: number }>();
  private oneShot = new Map<string, number>();
  /**
   * Which physical gamepad (Gamepad.index) plays as pad0, pad1...: a seat keeps its gamepad for as long as it is plugged
   * in, and an unplugged one leaves a hole (null) that the next gamepad to connect fills. Nobody else's seat shifts.
   */
  private seats: (number | null)[] = [];
  onKey: (code: string) => void = () => {};
  /** gamepad seat `k` (device `pad${k}`) was unplugged */
  onPadLost: (k: number) => void = () => {};
  constructor() {
    addEventListener('gamepaddisconnected', (e) => {
      const k = this.seats.indexOf((e as GamepadEvent).gamepad.index);
      if (k < 0) return;
      this.seats[k] = null;
      this.rs.delete(k);
      this.rsNext.delete(k);
      this.onPadLost(k);
    });
    addEventListener('keydown', (e) => {
      // Esc belongs to the client (onKey decides what it closes): cancelling the key stops a modal <dialog> from
      // closing itself underneath it
      if (e.code === 'Escape') e.preventDefault();
      // typing in a text field (lobby name, report note) is not game input
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) {
        if (e.code === 'Escape') this.onKey(e.code);
        return;
      }
      if (e.code in maps.solo || e.code === 'F1' || e.code === 'F8') e.preventDefault();
      if (!e.repeat) this.onKey(e.code);
      this.keys.add(e.code);
      this.tapped.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.tapped.clear();
    });
  }
  /** add a bit to a device's next mask only (e.g. REPORT) */
  pulse(dev: Device, bit: number) {
    this.oneShot.set(dev, (this.oneShot.get(dev) ?? 0) | bit);
  }
  setTouch(m: number) {
    this.touch = m;
  }
  setTouchAttack(m: number) {
    this.touchAttack = m;
  }

  read(devs: Device[]): number {
    let m = 0;
    for (const d of devs) {
      if (d === 'touch') m |= this.touch | this.touchAttack;
      else if (d.startsWith('pad')) m |= this.pad(Number(d.slice(3)));
      else {
        const map = d === 'kb1' ? maps.kb1 : d === 'kb2' ? maps.kb2 : maps.solo;
        for (const k of this.keys) m |= map[k] ?? 0;
        for (const k of this.tapped) m |= map[k] ?? 0;
      }
      const os = this.oneShot.get(d);
      if (os) {
        m |= os;
        this.oneShot.delete(d);
      }
    }
    if (m & B.L && m & B.R) m &= ~(B.L | B.R);
    if (m & B.AL && m & B.AR) m &= ~(B.AL | B.AR);
    if (m & B.AU && m & B.AD) m &= ~(B.AU | B.AD);
    return m;
  }
  /** call once per sim tick, after every device has been read */
  endTick() {
    this.tapped.clear();
    for (const [k, v] of this.rsNext) this.rs.set(k, v);
    this.rsNext.clear();
  }

  private pad(i: number): number {
    const g = this.gamepad(i);
    if (!g) return 0;
    const b = (n: number) => !!g.buttons[n]?.pressed;
    let m = 0;
    const ax = g.axes[0] ?? 0,
      ay = g.axes[1] ?? 0;
    if (ax < -0.4 || b(14)) m |= B.L;
    if (ax > 0.4 || b(15)) m |= B.R;
    if (ay < -0.5 || b(12)) m |= B.U;
    if (ay > 0.5 || b(13)) m |= B.D;
    if (b(0)) m |= B.JUMP;
    if (b(1) || b(2) || b(5) || b(7)) m |= B.ACT;
    if (b(3) || b(4)) m |= B.PING; // Y or LB: call your Matriarch
    if (b(9)) m |= B.START;
    // right stick: push to attack that way (8-way, like a phone drag); keep it pushed to attack again whenever ready
    const aim = aimBits(g.axes[2] ?? 0, g.axes[3] ?? 0, 0.5);
    const st = this.rs.get(i) ?? { aim: 0, n: 0 };
    if (aim) {
      m |= aim;
      if (!st.aim || (st.n & 1) === 0) m |= B.ACT;
    }
    this.rsNext.set(i, { aim, n: aim ? st.n + 1 : 0 }); // committed at endTick, so reading twice in a tick is harmless
    return m;
  }
  /** the gamepad in seat `k`, seating any that is plugged in and has no seat yet (lowest index first) */
  private gamepad(k: number): Gamepad | null {
    const pads = [...(navigator.getGamepads?.() ?? [])].filter((g): g is Gamepad => !!g && g.connected);
    for (let j = 0; j < this.seats.length; j++) {
      const idx = this.seats[j];
      if (idx !== null && !pads.some((g) => g.index === idx)) this.seats[j] = null;
    } // gone without an event
    for (const g of pads) {
      if (this.seats.includes(g.index)) continue;
      const hole = this.seats.indexOf(null);
      if (hole >= 0) this.seats[hole] = g.index;
      else this.seats.push(g.index);
    }
    const idx = this.seats[k];
    return idx === null || idx === undefined ? null : (pads.find((g) => g.index === idx) ?? null);
  }
  /** per slot: Jump / Down latched on by a tap (Options: hold or toggle) */
  private latch = new Map<number, { on: number; raw: number; air: number }>();
  /**
   * Hold-or-toggle assist: a tap on Jump or Down holds it until the next tap. A walker's latched Jump lets go once it
   * lands (so a tap is one full jump, and the next tap jumps again); a flyer's keeps flying until tapped off.
   */
  toggle(slot: number, raw: number, walker: boolean, onGround: boolean): number {
    const T = B.JUMP | B.D;
    const st = this.latch.get(slot) ?? { on: 0, raw: 0, air: 0 };
    const edge = raw & ~st.raw & T;
    st.on ^= edge;
    st.raw = raw;
    if (walker && st.on & B.JUMP && !(edge & B.JUMP)) {
      if (!onGround) st.air = 1;
      else if (st.air) {
        st.on &= ~B.JUMP;
        st.air = 0;
      }
    }
    if (!(st.on & B.JUMP)) st.air = 0;
    this.latch.set(slot, st);
    return (raw & ~T) | st.on;
  }
  clearLatches() {
    this.latch.clear();
  }
  padCount(): number {
    return [...(navigator.getGamepads?.() ?? [])].filter(Boolean).length;
  }
}

const POS: Record<string, string> = {
  l: 'left-4 bottom-14',
  r: 'left-[136px] bottom-14',
  u: 'left-[76px] bottom-[116px]',
  d: 'left-[76px] bottom-0',
  j: 'right-5 bottom-10 size-20 bg-[#3fbf6a]/55',
  a: 'right-28 bottom-24 size-[70px] bg-[#e5484d]/55',
  p: 'right-5 bottom-[120px] size-14 bg-[#e8c547]/45 text-[13px]',
};
/** On-screen controls for touch devices. */
export function mountTouch(el: HTMLElement, input: Input) {
  const btns: [string, number, string][] = [
    ['◀', B.L, 'l'],
    ['▶', B.R, 'r'],
    ['▲', B.U, 'u'],
    ['▼', B.D, 'd'],
    [t('touch.jump'), B.JUMP, 'j'],
    [t('touch.act'), 0, 'a'],
    [t('touch.ping'), B.PING, 'p'],
  ];
  el.innerHTML = btns
    .map(
      ([t, , c]) =>
        `<button class="tb pointer-events-auto absolute grid size-16 touch-none select-none place-items-center rounded-full border-2 border-white/35 bg-[#0a141c]/55 text-[15px] font-bold text-white ${POS[c]}" data-c="${c}" type="button">${t}</button>`,
    )
    .join('');
  const held = new Map<number, number>();
  const update = () => {
    let m = 0;
    for (const v of held.values()) m |= v;
    input.setTouch(m);
  };
  const bit = (c?: string) => btns.find((x) => x[2] === c)?.[1] ?? 0;
  // Act: tap to attack ahead, or push out from it to attack that way (held: again whenever ready)
  attachAttackStick(el.querySelector<HTMLElement>('[data-c="a"]')!, {
    onMask: (m) => input.setTouchAttack(m),
  });
  el.addEventListener('pointerdown', (e) => {
    const t = (e.target as HTMLElement).closest('.tb') as HTMLElement | null;
    if (!t || t.dataset.c === 'a') return;
    e.preventDefault();
    t.setPointerCapture(e.pointerId);
    held.set(e.pointerId, bit(t.dataset.c));
    update();
  });
  const up = (e: PointerEvent) => {
    held.delete(e.pointerId);
    update();
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}
