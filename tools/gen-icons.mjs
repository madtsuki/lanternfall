// Brand mark, favicons, app icons and the social card. node tools/gen-icons.mjs
// The mark: a garden lantern whose glass glows Dusk violet on one side and Dawn amber on the other, with a glowseed
// falling from it. SVGs are written always; PNGs and favicon.ico are rasterised with headless Chrome (set CHROME, or
// it looks in the Playwright browser cache), so no image library is needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const pal = JSON.parse(fs.readFileSync('assets/palette.json', 'utf8'));
const { dusk, dawn } = pal.teams;
const NIGHT = '#07101e',
  FRAME = '#332b45',
  FRAME_LITE = '#6a5d82',
  SEED = pal.neutral.seed,
  CREAM = pal.neutral.cream;

/** the lantern and its falling seed, drawn in a 512 box; `pad` shrinks it toward the centre (maskable icons) */
function mark(id, { bg = true, pad = 0 } = {}) {
  const s = (512 - pad * 2) / 512;
  const defs = `
  <radialGradient id="${id}bg" cx=".5" cy=".42" r=".75"><stop offset="0" stop-color="#16294a"/><stop offset=".6" stop-color="${NIGHT}"/><stop offset="1" stop-color="#03070c"/></radialGradient>
  <radialGradient id="${id}halo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${dawn.glow}" stop-opacity=".7"/><stop offset=".45" stop-color="${dusk.lite}" stop-opacity=".28"/><stop offset="1" stop-color="${dusk.pri}" stop-opacity="0"/></radialGradient>
  <linearGradient id="${id}glass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${dusk.pri}"/><stop offset=".3" stop-color="${dusk.glow}"/><stop offset=".5" stop-color="#fff8e4"/><stop offset=".7" stop-color="${dawn.glow}"/><stop offset="1" stop-color="${dawn.pri}"/></linearGradient>
  <radialGradient id="${id}seed" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="${SEED}"/><stop offset="1" stop-color="${pal.neutral.seedGlow}" stop-opacity="0"/></radialGradient>`;
  const lantern = `
  <circle cx="256" cy="250" r="200" fill="url(#${id}halo)"/>
  <path d="M256 58 a30 30 0 1 1 -0.1 0" fill="none" stroke="${FRAME}" stroke-width="16"/>
  <path d="M256 58 a30 30 0 0 1 28 19" fill="none" stroke="${FRAME_LITE}" stroke-width="6" stroke-linecap="round"/>
  <path d="M170 150 Q172 116 206 112 H306 Q340 116 342 150 Z" fill="${FRAME}"/>
  <rect x="148" y="144" width="216" height="222" rx="78" fill="url(#${id}glass)" stroke="${FRAME}" stroke-width="18"/>
  <ellipse cx="256" cy="252" rx="44" ry="56" fill="#ffffff" opacity=".55"/>
  <ellipse cx="256" cy="256" rx="26" ry="34" fill="#fffef4"/>
  <path d="M256 152 V360" stroke="${FRAME}" stroke-width="12"/>
  <path d="M190 172 Q170 210 176 262" fill="none" stroke="#ffffff" stroke-opacity=".7" stroke-width="10" stroke-linecap="round"/>
  <rect x="178" y="356" width="156" height="34" rx="16" fill="${FRAME}"/>
  <circle cx="250" cy="404" r="4" fill="${SEED}" opacity=".35"/><circle cx="262" cy="418" r="5" fill="${SEED}" opacity=".55"/>
  <circle cx="256" cy="452" r="34" fill="url(#${id}seed)"/>
  <path d="M256 432 C270 446 268 466 256 470 C244 466 242 446 256 432 Z" fill="#fffde0"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
<defs>${defs}</defs>
${bg ? `<rect width="512" height="512" rx="${pad ? 0 : 112}" fill="url(#${id}bg)"/>` : ''}
<g transform="translate(${pad} ${pad}) scale(${s})">${lantern}</g>
</svg>
`;
}

/** the 16 px favicon: the same lantern with fewer, chunkier parts so it still reads */
function tiny() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${dusk.lite}"/><stop offset=".5" stop-color="#fff8e4"/><stop offset="1" stop-color="${dawn.lite}"/></linearGradient></defs>
<rect width="32" height="32" rx="7" fill="${NIGHT}"/>
<circle cx="16" cy="15" r="13" fill="${dawn.glow}" opacity=".18"/>
<rect x="11" y="5" width="10" height="3" rx="1.5" fill="${FRAME_LITE}"/>
<rect x="8.5" y="7.5" width="15" height="15" rx="5.5" fill="url(#g)" stroke="${FRAME}" stroke-width="1.6"/>
<rect x="15.3" y="8" width="1.4" height="14" fill="${FRAME}"/>
<rect x="10.5" y="22" width="11" height="2.6" rx="1.3" fill="${FRAME_LITE}"/>
<circle cx="16" cy="28" r="2.2" fill="${SEED}"/>
</svg>
`;
}

/** 1200x630 card for link previews */
function card() {
  const m = mark('c', { bg: false }).replace(/<svg[^>]*>|<\/svg>/g, '');
  return `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@700&family=Nunito+Sans:wght@700&display=block" rel="stylesheet">
<style>html,body{margin:0;width:1200px;height:630px;overflow:hidden}
body{display:flex;align-items:center;gap:24px;padding:0 70px;box-sizing:border-box;background:radial-gradient(ellipse at 30% 45%,#1a2c52 0%,${NIGHT} 55%,#03070c 100%);font-family:'Nunito Sans',sans-serif}
svg{width:380px;height:380px;flex:none}
h1{margin:0;font:700 112px/1 Fredoka,sans-serif;letter-spacing:1px;background:linear-gradient(90deg,${dusk.glow},#fff3cc 50%,${dawn.lite});-webkit-background-clip:text;color:transparent}
p{margin:22px 0 0 6px;font-size:36px;color:${CREAM};opacity:.85}
b{color:${dusk.lite}} i{font-style:normal;color:${dawn.lite}}</style></head><body>
<svg viewBox="0 0 512 512">${m}</svg>
<div><h1>Lanternfall</h1><p><b>Dusk</b> vs <i>Dawn</i>. Two firefly colonies,<br>four ways to win, one night.</p></div>
</body></html>`;
}

/** PNG-in-ICO: Windows Vista+ and every browser read it */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(({ size, buf }, i) => {
    const e = 6 + i * 16;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(buf.length, e + 8);
    head.writeUInt32LE(off, e + 12);
    off += buf.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.buf)]);
}

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const roots = [
    path.join(os.homedir(), 'AppData/Local/ms-playwright'),
    path.join(os.homedir(), '.cache/ms-playwright'),
    path.join(os.homedir(), 'Library/Caches/ms-playwright'),
  ];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs
      .readdirSync(r)
      .filter((x) => /^chromium-\d+$/.test(x))
      .sort()
      .reverse()) {
      for (const exe of [
        'chrome-win64/chrome.exe',
        'chrome-win/chrome.exe',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      ]) {
        const p = path.join(r, d, exe);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-icons-'));
function shoot(chrome, html, w, h, out) {
  const f = path.join(tmp, `${path.basename(out)}.html`);
  fs.writeFileSync(f, html);
  execFileSync(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${w},${h}`,
      '--virtual-time-budget=4000',
      `--screenshot=${path.resolve(out)}`,
      `file:///${f.replace(/\\/g, '/')}`,
    ],
    { stdio: 'ignore' },
  );
}
const svgPage = (svg, size) =>
  `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`;

// ---- vector files (served from the web root: assets/ is vite's publicDir)
fs.writeFileSync('assets/icon.svg', mark('i'));
fs.writeFileSync('assets/ui/mark.svg', mark('m', { bg: false }));
fs.writeFileSync(
  'assets/site.webmanifest',
  JSON.stringify(
    {
      name: 'Lanternfall',
      short_name: 'Lanternfall',
      description:
        'Two firefly colonies, four ways to win. A team arena game for the couch, the phone and online.',
      start_url: './',
      scope: './',
      display: 'fullscreen',
      orientation: 'landscape',
      background_color: NIGHT,
      theme_color: '#03070c',
      icons: [
        { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log('wrote assets/icon.svg, assets/ui/mark.svg, assets/site.webmanifest');

// ---- raster files
const chrome = findChrome();
if (!chrome) {
  console.log('no Chrome found (set CHROME=...): skipped PNGs and favicon.ico');
  process.exit(0);
}
const square = (svg, size, out) => shoot(chrome, svgPage(svg, size), size, size, out);
square(mark('a'), 192, 'assets/icon-192.png');
square(mark('b'), 512, 'assets/icon-512.png');
square(mark('k', { pad: 70 }).replace('rx="0"', ''), 512, 'assets/icon-maskable-512.png');
square(mark('t', { pad: 0 }).replace(/rx="112"/, 'rx="0"'), 180, 'assets/apple-touch-icon.png');
const parts = [
  [16, tiny()],
  [32, tiny()],
  [48, mark('f')],
].map(([size, svg]) => {
  const o = path.join(tmp, `ico-${size}.png`);
  square(svg, size, o);
  return { size, buf: fs.readFileSync(o) };
});
fs.writeFileSync('assets/favicon.ico', ico(parts));
shoot(chrome, card(), 1200, 630, 'assets/og.png');
fs.rmSync(tmp, { recursive: true, force: true });
console.log('wrote icon-192/512, icon-maskable-512, apple-touch-icon, favicon.ico, og.png');
