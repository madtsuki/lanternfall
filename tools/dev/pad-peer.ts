// Dev helper: join a party (TV + phones) room as a phone, take a slot, wiggle, report what the screen says.
//   npx tsx tools/dev/pad-peer.ts CODE [slot] [ws url] [seconds]
import { NetClient } from '../../src/net/online';
import { B } from '../../src/sim/bits';

const [code, slotArg = '5', url = 'ws://localhost:8787/ws', secs = '6'] = process.argv.slice(2);
if (!code) {
  console.error('usage: pad-peer.ts CODE [slot] [url] [seconds]');
  process.exit(1);
}
const c = new NetClient(url);
let fbs = 0,
  buzzes = 0;
c.onRoom = (r) => console.log(`room ${r.code} playing=${r.playing} mine=${r.slots.findIndex((s) => s.mine)}`);
c.onFb = (d, buzz) => {
  fbs++;
  if (buzz) buzzes++;
  if (fbs <= 3 || buzz) console.log('fb', JSON.stringify(d), buzz ?? '');
};
c.onError = (m) => console.log('err', m);
c.join(code, 'Bo', 'phone');
setTimeout(() => c.claim(Number(slotArg)), 300);
const moves = [B.L, B.L | B.JUMP, B.R, B.R | B.ACT, 0];
let i = 0;
const t = setInterval(() => c.pad(moves[i++ % moves.length]), 250);
setTimeout(
  () => {
    clearInterval(t);
    console.log(`done: ${fbs} updates, ${buzzes} buzzes`);
    c.close();
    setTimeout(() => process.exit(0), 200);
  },
  Number(secs) * 1000,
);
