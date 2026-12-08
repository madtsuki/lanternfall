// Bundles the relay into one file (build/relay.js) with the app version and commit baked in. npm run build:relay
import fs from 'node:fs';
import { build } from 'esbuild';
import { buildDefines } from './build-info.mjs';

await build({
  entryPoints: ['apps/server/relay.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['bufferutil', 'utf-8-validate'],
  outfile: 'build/relay.js',
  define: buildDefines(),
  logLevel: 'info',
});
// the repo is "type": "module" but this bundle is CommonJS: mark its folder as such so `npm start` can run it
fs.writeFileSync('build/package.json', JSON.stringify({ type: 'commonjs' }));
