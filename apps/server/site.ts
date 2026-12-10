// The relay's HTTP app: the kit's (request ids, security headers, a span and a log line per request, health,
// readiness, version, the debug routes, the signed-in player and the built site), with the game's one route of
// its own (uploads.ts).
import { config } from './config';
import { createApp, type Challenge, type IdentityProvider, type Runtime } from './kit/index';
import { rootLog } from './observe';
import { uploadRoutes } from './uploads';

export interface SiteParts {
  identity: IdentityProvider;
  /** the check that a person is hosting: the page asks at `/api/challenge` whether there is one */
  challenge: Challenge;
  runtime: Runtime;
  /** null when the relay can take new rooms; otherwise a short reason */
  notReady(): string | null;
  /** the relay's counts for `/debug/vars`: numbers only, never an id or a room code */
  vars(): Record<string, number>;
}

/** The request handler for everything that is not the socket. */
export function createSite(parts: SiteParts): ReturnType<typeof createApp> {
  const app = createApp({
    config: config.kit,
    log: rootLog,
    identity: parts.identity,
    challenge: parts.challenge,
    runtime: parts.runtime,
    staticDir: config.serveStatic ? config.staticDir : '',
    frameAncestors: config.frameAncestors,
    notReady: parts.notReady,
    vars: parts.vars,
  });
  app.route('/', uploadRoutes());
  return app;
}
