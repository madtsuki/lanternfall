// Join a relay room as a remote "human" seat driven by a random-input fuzzer, at 60 Hz.
// Handy for testing online play with one browser:  npx tsx tools/dev/bot-peer.ts CODE [slot] [ws-url]
import { NetClient } from '../../src/net/online';
const [code, slotArg, url = 'ws://localhost:8787/ws'] = process.argv.slice(2);
if (!code) {
  console.error('usage: bot-peer CODE [slot] [url]');
  process.exit(1);
}
const c = new NetClient(url);
let a = 7,
  m = 0,
  left = 0;
const r = () => (a = (Math.imul(a, 1103515245) + 12345) >>> 0) / 4294967296;
const pad = () => {
  if (--left <= 0) {
    m = (Math.floor(r() * 64) & ~3) | [0, 1, 2][Math.floor(r() * 3)];
    left = 4 + Math.floor(r() * 30);
  }
  return m;
};
let claimed = false;
c.onRoom = (room) => {
  if (claimed) return;
  const want =
    slotArg !== undefined ? Number(slotArg) : room.slots.findIndex((s) => !s.owner && s.team === 1);
  claimed = true;
  c.claim(want);
  console.log(`joined ${room.code}, claiming slot ${want}`);
};
c.onError = (e) => console.error('error:', e);
c.onDesync = (t) => console.error('DESYNC at', t);
c.onStart = (s, mine) => {
  console.log('match started, my slots', mine);
  let next = performance.now(),
    frames = 0;
  const loop = () => {
    const now = performance.now();
    while (next <= now) {
      if (frames++ > 180) s.tick(() => pad());
      next += 1000 / 60;
    }
    if (frames % 600 === 0)
      console.log(
        `tick ${s.s.tick} confirmed ${s.stats.confirmed} rollbacks ${s.stats.rollbacks} max ${s.stats.maxDepth} stalls ${s.stats.stalls}`,
      );
    if (s.ended) {
      console.log('ended', s.s.winBy);
      setTimeout(() => {
        c.close();
        process.exit(0);
      }, 2000);
      return;
    }
    setTimeout(loop, 4);
  };
  loop();
};
c.join(code, 'NodePeer');
