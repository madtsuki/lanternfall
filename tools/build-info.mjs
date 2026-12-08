// The app version (package.json) and the git commit a build came from, for vite and the relay bundle to bake
// in. GIT_COMMIT wins (Docker builds have no .git; CI passes it as a build arg), then `git rev-parse`, then
// 'unknown'.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

export function buildInfo() {
  const version =
    JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0';
  let commit = process.env.GIT_COMMIT || '';
  if (!commit) {
    try {
      // no shell: the arguments go to git as they are
      commit = execFileSync('git', ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
    } catch {
      // not a checkout
    }
  }
  return { version, commit: commit || 'unknown' };
}

/** the same values as compile-time constants (vite `define`, esbuild `define`) */
export function buildDefines() {
  const { version, commit } = buildInfo();
  return { __APP_VERSION__: JSON.stringify(version), __GIT_COMMIT__: JSON.stringify(commit) };
}
