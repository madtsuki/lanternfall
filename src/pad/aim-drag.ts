// Attack stick for touch screens (phone controller and the in-browser touch overlay), the right-thumb twin of the
// move stick. Touch anywhere in its zone: the stick appears under the thumb. Push it out and the firefly attacks that
// way at once (8 directions); swing it to a new direction and it attacks that way straight away; keep it pushed and it
// attacks again whenever the attack is ready. While pushed, the aim bits are held, so the big screen draws the arrow.
// A tap without pushing attacks the way the firefly faces, and so does a thumb resting on it without pushing (after
// HOLD_MS, then again whenever ready), so nobody has to discover that letting go is what attacks. Forms that don't aim
// (Glimmers) get a plain button: Action held while touching.
import { B } from '../sim/bits';

const DEAD = 22; // px of push before it aims
const LETGO = 9; // once aiming, it keeps aiming until the thumb is back this close to the middle (thumbs drift)
const RIM = 52; // the base follows a thumb that pushes past this, so swinging round stays quick
const KEEP = (30 * Math.PI) / 180; // stay in the current direction until the thumb is this far from its centre line
const PULSE_MS = 34; // the attack bit stays down about two ticks, so no tick misses it
const REPEAT_MS = 84; // held: press again this often (cooldowns decide when it actually attacks)
const HOLD_MS = 180; // a thumb resting without pushing this long attacks ahead (a push to aim comes sooner than this)
const AIMS = [B.AR, B.AR | B.AD, B.AD, B.AL | B.AD, B.AL, B.AL | B.AU, B.AU, B.AR | B.AU]; // by 45° sector, clockwise from right

/** the 8-way aim bits for a push of (dx, dy) screen px, or 0 inside the dead zone; `cur` keeps the current direction near a sector edge */
export function aimBits(dx: number, dy: number, dead = DEAD, cur = 0): number {
  if (Math.hypot(dx, dy) < dead) return 0;
  const a = Math.atan2(dy, dx);
  const ci = AIMS.indexOf(cur);
  if (ci >= 0) {
    let d = Math.abs(a - ci * (Math.PI / 4));
    d = Math.min(d, 2 * Math.PI - d);
    if (d < KEEP) return cur;
  }
  return AIMS[(Math.round(a / (Math.PI / 4)) + 8) % 8];
}

export interface AttackStickOpts {
  /** the mask this stick contributes now (aim bits and/or ACT) */
  onMask: (m: number) => void;
  /** false: a plain button (ACT while held), for forms that don't aim */
  aimable?: () => boolean;
  /** the aim changed (0 = none) */
  onAim?: (bits: number) => void;
  onFire?: () => void;
  /** optional visuals: a base that appears under the thumb, and a knob that follows it (positioned in the zone's box) */
  base?: HTMLElement;
  knob?: HTMLElement;
  /** where the base rests when untouched */
  park?: () => void;
}

export function attachAttackStick(zone: HTMLElement, o: AttackStickOpts) {
  let id = -1,
    ox = 0,
    oy = 0,
    aim = 0,
    aimed = false,
    plain = false,
    act = false;
  let pulse: ReturnType<typeof setTimeout> | undefined,
    repeat: ReturnType<typeof setInterval> | undefined,
    hold: ReturnType<typeof setTimeout> | undefined;
  const send = () => o.onMask(plain ? (id >= 0 ? B.ACT : 0) : aim | (act ? B.ACT : 0));
  const fire = () => {
    if (act) return; // still down from the last press: the sim already saw it
    act = true;
    o.onFire?.();
    send();
    pulse = setTimeout(() => {
      pulse = undefined;
      act = false;
      send();
    }, PULSE_MS);
  };
  const stopRepeat = () => {
    clearInterval(repeat);
    repeat = undefined;
    clearTimeout(hold);
    hold = undefined;
  };
  const place = (x: number, y: number) => {
    if (o.base) {
      o.base.style.left = `${x}px`;
      o.base.style.top = `${y}px`;
    }
  };
  const knobAt = (dx: number, dy: number) => {
    if (!o.knob) return;
    const d = Math.hypot(dx, dy),
      k = d > RIM ? RIM / d : 1;
    o.knob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`;
  };

  zone.addEventListener('pointerdown', (e) => {
    if (id >= 0) return;
    e.preventDefault();
    zone.setPointerCapture(e.pointerId);
    const z = zone.getBoundingClientRect();
    id = e.pointerId;
    ox = e.clientX - z.left;
    oy = e.clientY - z.top;
    aim = 0;
    aimed = false;
    plain = o.aimable ? !o.aimable() : false;
    zone.dataset.on = '';
    place(ox, oy);
    knobAt(0, 0);
    if (o.base) o.base.style.opacity = '1';
    send();
    // resting without pushing: attack ahead, and keep attacking while it rests
    if (!plain)
      hold = setTimeout(() => {
        hold = undefined;
        if (id < 0 || aim) return;
        aimed = true;
        fire();
        repeat = setInterval(fire, REPEAT_MS);
      }, HOLD_MS);
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id || plain) return;
    const z = zone.getBoundingClientRect();
    let dx = e.clientX - z.left - ox,
      dy = e.clientY - z.top - oy;
    const d = Math.hypot(dx, dy);
    if (d > RIM) {
      const k = (d - RIM) / d;
      ox += dx * k;
      oy += dy * k;
      dx -= dx * k;
      dy -= dy * k;
      place(ox, oy);
    }
    knobAt(dx, dy);
    const a = aimBits(dx, dy, aim ? LETGO : DEAD, aim);
    if (a === aim) return;
    aim = a;
    o.onAim?.(a);
    stopRepeat();
    if (a) {
      aimed = true;
      fire();
      repeat = setInterval(fire, REPEAT_MS);
    }
    send();
  });
  const up = (e: PointerEvent, cancel = false) => {
    if (e.pointerId !== id) return;
    id = -1;
    delete zone.dataset.on;
    stopRepeat();
    const tap = !plain && !aimed && !cancel;
    if (aim) {
      aim = 0;
      o.onAim?.(0);
    }
    if (o.park) o.park();
    else if (o.base) o.base.style.opacity = '';
    knobAt(0, 0);
    if (tap) fire(); // a tap attacks the way the firefly faces
    send();
  };
  zone.addEventListener('pointerup', (e) => up(e));
  zone.addEventListener('pointercancel', (e) => up(e, true));
  zone.addEventListener('lostpointercapture', (e) => up(e));
}
