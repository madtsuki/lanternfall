// Which build this is: the app version from package.json and the git commit, baked in by vite and the relay bundle
// (tools/build-info.mjs). Unbundled runs (tsx tests, the dev relay) read APP_VERSION / GIT_COMMIT or say 'dev'.
declare const __APP_VERSION__: string | undefined;
declare const __GIT_COMMIT__: string | undefined;
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : env.APP_VERSION || 'dev';
export const GIT_COMMIT: string =
  typeof __GIT_COMMIT__ !== 'undefined' ? __GIT_COMMIT__ : env.GIT_COMMIT || 'dev';
/** "0.1.0 (ab12cd3)" */
export const BUILD_LABEL = `${APP_VERSION}${GIT_COMMIT !== 'dev' && GIT_COMMIT !== 'unknown' ? ` (${GIT_COMMIT.slice(0, 7)})` : ''}`;
