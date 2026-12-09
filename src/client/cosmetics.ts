// Wearables: a small hat for this device's fireflies. Free to pick, saved with the options on this device, never in
// the sim or a match log (a match plays the same with or without one). They are drawn small and outlined, in muted
// colours kept clear of what a firefly's colours mean in play: team violet/orange, swift cyan, seed lime.
// "Seasonal" (the default) wears whatever fits today's date, and nothing between holidays.
import { t, tKey } from './i18n';

export interface Wearable {
  /** also names its text: `hat.<id>.name`, and `hat.<id>.note` for a holiday hat (data/strings) */
  id: string;
  icon: string;
  /** which shelf of the wardrobe */
  group: 'Everyday' | 'Winter' | 'Spring' | 'Summer' | 'Autumn';
  /** when Seasonal wears it: [from, to] as month*100 + day, inclusive; from > to wraps the new year */
  when?: [number, number][];
}

export const WEARABLES: Wearable[] = [
  { id: 'none', icon: '∅', group: 'Everyday' },
  { id: 'leaf', icon: '🍃', group: 'Everyday' },
  { id: 'acorn', icon: '🌰', group: 'Everyday' },
  { id: 'mushroom', icon: '🍄', group: 'Everyday' },
  { id: 'flower', icon: '🌸', group: 'Everyday' },
  { id: 'crown', icon: '👑', group: 'Everyday' },
  { id: 'star', icon: '⭐', group: 'Everyday' },
  // checked in this order by Seasonal, so a short holiday inside a longer season wins (Valentine's inside Lunar New Year)
  {
    id: 'heart',
    icon: '💗',
    group: 'Winter',
    when: [[207, 214]],
  },
  { id: 'santa', icon: '🎅', group: 'Winter', when: [[1201, 1226]] },
  { id: 'antlers', icon: '🦌', group: 'Winter' },
  { id: 'party', icon: '🎉', group: 'Winter', when: [[1227, 107]] },
  {
    id: 'lantern',
    icon: '🏮',
    group: 'Winter',
    when: [[120, 220]],
  },
  {
    id: 'beanie',
    icon: '❄️',
    group: 'Winter',
    when: [
      [108, 119],
      [221, 228],
    ],
  },
  {
    id: 'shamrock',
    icon: '☘️',
    group: 'Spring',
    when: [[310, 317]],
  },
  {
    id: 'bunny',
    icon: '🐰',
    group: 'Spring',
    when: [[325, 420]],
  },
  {
    id: 'sparkler',
    icon: '🎇',
    group: 'Summer',
    when: [[701, 714]],
  },
  {
    id: 'straw',
    icon: '👒',
    group: 'Summer',
    when: [
      [615, 630],
      [715, 831],
    ],
  },
  { id: 'witch', icon: '🧙', group: 'Autumn', when: [[1015, 1031]] },
  { id: 'ghost', icon: '👻', group: 'Autumn' },
  { id: 'diya', icon: '🪔', group: 'Autumn', when: [[1101, 1114]] },
  {
    id: 'maple',
    icon: '🍁',
    group: 'Autumn',
    when: [
      [922, 1014],
      [1115, 1130],
    ],
  },
];
export const SEASONAL = 'seasonal';
/** a hat's name in the player's language */
export const hatName = (id: string) => tKey(`hat.${id}.name`);
/** the holiday a hat is for, in the player's language ('' for an everyday hat) */
export const hatNote = (id: string) => tKey(`hat.${id}.note`, undefined, '');
/** a wardrobe shelf's heading */
export const hatGroupName = (group: Wearable['group']) => t(`hat.group.${group}`);
const byId = new Map(WEARABLES.map((w) => [w.id, w]));
export const wearable = (id: string) => byId.get(id);

const inRange = (md: number, [a, b]: [number, number]) => (a <= b ? md >= a && md <= b : md >= a || md <= b);
/** what Seasonal wears on `date` (local time: it's this person's holiday), or 'none' between holidays */
export function seasonalHat(date = new Date()): string {
  const md = (date.getMonth() + 1) * 100 + date.getDate();
  return WEARABLES.find((w) => w.when?.some((r) => inRange(md, r)))?.id ?? 'none';
}
/** the hat to draw for a choice: Seasonal resolves by date; an unknown id (an old save) is no hat */
export const resolveHat = (choice: string, date = new Date()) =>
  choice === SEASONAL ? seasonalHat(date) : byId.has(choice) ? choice : 'none';

/**
 * Where a hat sits in each character pose, in the art's own units (tools/gen-assets.mjs draws them facing right):
 * the brim's centre, its tilt in radians and its scale. Each pose's body tilt and lift are applied as the art does.
 * - Glimmer, Gossamer: on top of the head, between the antennae.
 * - Carrying a seed: tipped back off the back of the head, so the seed held overhead stays clear.
 * - Embers: perched on the back of the helmet, clear of the plume (the plume says "Ember").
 * - Matriarch: tucked behind her crown, tipped back (the crown says "Matriarch").
 */
export function hatAnchor(id: string): { x: number; y: number; r: number; k: number } {
  const pose = id.slice(id.lastIndexOf('_') + 1);
  const rot = (x: number, y: number, deg: number, cx: number, cy: number) => {
    const a = (deg * Math.PI) / 180,
      dx = x - cx,
      dy = y - cy;
    return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
  };
  if (id.includes('.matriarch_')) {
    const body = pose === 'dive' ? 32 : 0;
    const [x, y] = rot(55, 33, body, 50, 50);
    return { x, y, r: -0.5 + (body * Math.PI) / 180, k: 0.8 };
  }
  const ember = id.includes('.ember_'),
    carry = pose === 'carry';
  const tilt = ({ run: -8, jump: -12, fly: -10, strike: -4, shoot: -6 } as Record<string, number>)[pose] ?? 0;
  const lift = pose === 'jump' || (ember && pose !== 'idle') ? -5 : 0;
  const [bx, by, br, k] = ember
    ? [38, 21, -0.55, 0.62]
    : carry
      ? [37, 21, -0.6, 0.66]
      : [43, 19, -0.12, 0.72];
  const [x, y] = rot(bx, by, tilt, 34, 36);
  return { x, y: y + lift, r: br + (tilt * Math.PI) / 180, k };
}
