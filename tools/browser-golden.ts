// Golden replays in a browser (AGENTS.md §8): the replay verifier, bundled with esbuild, runs in headless
// Chromium (Playwright) against every tests/golden/*.ndjson. Fails on any hash mismatch, on a log with
// nothing to check, and on any difference from what Node's verifier says about the same log.
//   npm run test:browser [-- <dir or log> ...]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { verify, type VerifyResult } from '../src/net/replay';
import { bundle, launch } from './render';

declare global {
  // set by the bundle below, in the browser page only
  var __verify: typeof verify;
}

const GOLDEN_DIR = path.join(import.meta.dirname, '..', 'tests', 'golden');
const VERIFIER_ENTRY = `import { verify } from './src/net/replay'; globalThis.__verify = verify;`;

/** The .ndjson logs of a directory, or the file itself. */
function logsIn(target: string): string[] {
  if (!fs.statSync(target).isDirectory()) {
    return [target];
  }
  return fs
    .readdirSync(target)
    .filter((name) => name.endsWith('.ndjson'))
    .sort()
    .map((name) => path.join(target, name));
}

/** Why a log fails in the browser, or '' when it reproduces there exactly as it does in Node. */
function failure(inBrowser: VerifyResult, inNode: VerifyResult): string {
  if (!inBrowser.ok) {
    return `${inBrowser.reason ?? 'mismatch'} at tick ${inBrowser.mismatchAt}`;
  }
  if (inBrowser.checked === 0) {
    return 'no hashes checked';
  }
  if (JSON.stringify(inBrowser) !== JSON.stringify(inNode)) {
    return `browser ${JSON.stringify(inBrowser)} != node ${JSON.stringify(inNode)}`;
  }
  return '';
}

const { positionals } = parseArgs({ allowPositionals: true });
const files = (positionals.length > 0 ? positionals : [GOLDEN_DIR]).flatMap(logsIn);
if (files.length === 0) {
  console.error('no golden logs');
  process.exit(1);
}

const verifierScript = await bundle({ code: VERIFIER_ENTRY });
const browser = await launch();
let failed = 0;
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: verifierScript });
  console.log(`golden replays in ${browser.browserType().name()} ${browser.version()}`);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const inBrowser = await page.evaluate((logText) => globalThis.__verify(logText), text);
    const why = failure(inBrowser, verify(text));
    if (why) {
      failed++;
    }
    const counts = `${inBrowser.checked} hashes, ${inBrowser.finalTick} ticks`;
    console.log(`${why ? 'FAIL' : 'ok  '} ${path.basename(file)}  ${counts}${why ? `  ${why}` : ''}`);
  }
} finally {
  await browser.close();
}
if (failed > 0) {
  console.error(`${failed} of ${files.length} golden replays failed in the browser`);
  process.exit(1);
}
console.log(`${files.length} golden replays reproduce in the browser`);
