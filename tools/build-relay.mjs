// Bundles the relay into one file (build/relay.mjs) with the app version and commit baked in, so the image
// needs no node_modules. npm run build:relay
import { build } from 'esbuild';
import { buildDefines } from './build-info.mjs';

await build({
  entryPoints: ['apps/server/relay.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  // an ES module: the relay waits for its telemetry and logger before anything else loads (apps/server/observe.ts)
  format: 'esm',
  // optional native speed-ups of `ws`, and the development-only log formatter: the relay runs without them
  external: ['bufferutil', 'utf-8-validate', 'pino-pretty'],
  outfile: 'build/relay.mjs',
  define: buildDefines(),
  // bundled CommonJS packages call require() for Node's own modules
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
