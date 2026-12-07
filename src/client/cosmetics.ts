// Wearables: a small hat for this device's fireflies. Free to pick, saved with the options on this device, never in
// the sim or a match log (a match plays the same with or without one). They are drawn small and outlined, in muted
// colours kept clear of what a firefly's colours mean in play: team violet/orange, swift cyan, seed lime.
// "Seasonal" (the default) wears whatever fits today's date, and nothing between holidays.

export interface Wearable {
  id: string; name: string; icon: string;
  /** which shelf of the wardrobe */
  group: 'Everyday' | 'Winter' | 'Spring' | 'Summer' | 'Autumn';
  /** when Seasonal wears it: [from, to] as month*100 + day, inclusive; from > to wraps the new year */
  when?: [number, number][];
  /** the holiday, for the wardrobe's caption */
  note?: string;
}

export const WEARABLES: Wearable[] = [
  { id: 'none', name: 'No hat', icon: '∅', group: 'Everyday' },
  { id: 'leaf', name: 'Leaf', icon: '🍃', group: 'Everyday' },
  { id: 'acorn', name: 'Acorn cap', icon: '🌰', group: 'Everyday' },
  { id: 'mushroom', name: 'Toadstool', icon: '🍄', group: 'Everyday' },
  { id: 'flower', name: 'Flower', icon: '🌸', group: 'Everyday' },
  { id: 'crown', name: 'Crown', icon: '👑', group: 'Everyday' },
  { id: 'star', name: 'Star', icon: '⭐', group: 'Everyday' },
  // checked in this order by Seasonal, so a short holiday inside a longer season wins (Valentine's inside Lunar New Year)
  { id: 'heart', name: 'Heart band', icon: '💗', group: 'Winter', note: 'Valentine’s Day', when: [[207, 214]] },
  { id: 'santa', name: 'Santa hat', icon: '🎅', group: 'Winter', note: 'Christmas', when: [[1201, 1226]] },
  { id: 'antlers', name: 'Antlers', icon: '🦌', group: 'Winter', note: 'Winter holidays' },
  { id: 'party', name: 'Party hat', icon: '🎉', group: 'Winter', note: 'New Year', when: [[1227, 107]] },
  { id: 'lantern', name: 'Red lantern', icon: '🏮', group: 'Winter', note: 'Lunar New Year', when: [[120, 220]] },
  { id: 'beanie', name: 'Snow beanie', icon: '❄️', group: 'Winter', note: 'Snow days', when: [[108, 119], [221, 228]] },
  { id: 'shamrock', name: 'Shamrock', icon: '☘️', group: 'Spring', note: 'St Patrick’s Day', when: [[310, 317]] },
  { id: 'bunny', name: 'Bunny ears', icon: '🐰', group: 'Spring', note: 'Easter and spring', when: [[325, 420]] },
  { id: 'sparkler', name: 'Sparkler', icon: '🎇', group: 'Summer', note: 'Summer festivals', when: [[701, 714]] },
  { id: 'straw', name: 'Straw hat', icon: '👒', group: 'Summer', note: 'Summer holidays', when: [[615, 630], [715, 831]] },
  { id: 'witch', name: 'Witch hat', icon: '🧙', group: 'Autumn', note: 'Halloween', when: [[1015, 1031]] },
  { id: 'ghost', name: 'Little ghost', icon: '👻', group: 'Autumn', note: 'Halloween' },
  { id: 'diya', name: 'Diya lamp', icon: '🪔', group: 'Autumn', note: 'Diwali', when: [[1101, 1114]] },
  { id: 'maple', name: 'Maple leaf', icon: '🍁', group: 'Autumn', note: 'Autumn and harvest', when: [[922, 1014], [1115, 1130]] },
];
export const SEASONAL = 'seasonal';
const byId = new Map(WEARABLES.map((w) => [w.id, w]));
export const wearable = (id: string) => byId.get(id);

const inRange = (md: number, [a, b]: [number, number]) => a <= b ? md >= a && md <= b : md >= a || md <= b;
/** what Seasonal wears on `date` (local time: it's this person's holiday), or 'none' between holidays */
export function seasonalHat(date = new Date()): string {
  const md = (date.getMonth() + 1) * 100 + date.getDate();
  return WEARABLES.find((w) => w.when?.some((r) => inRange(md, r)))?.id ?? 'none';
}
/** the hat to draw for a choice: Seasonal resolves by date; an unknown id (an old save) is no hat */
export const resolveHat = (choice: string, date = new Date()) => choice === SEASONAL ? seasonalHat(date) : byId.has(choice) ? choice : 'none';
