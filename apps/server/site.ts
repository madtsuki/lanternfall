// The relay's HTTP app: the kit's (request ids, security headers, a span and a log line per request, health,
// readiness, version, the debug routes, the signed-in player and the built site), with the game's one route of
// its own (uploads.ts) and validators for the built site's files.
import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import { etag } from 'hono/etag';
import { config } from './config';
import { createApp, type IdentityProvider, type Runtime } from './kit/index';
import { rootLog } from './observe';
import { uploadRoutes } from './uploads';

export interface SiteParts {
  identity: IdentityProvider;
  runtime: Runtime;
  /** null when the relay can take new rooms; otherwise a short reason */
  notReady(): string | null;
  /** the relay's counts for `/debug/vars`: numbers only, never an id or a room code */
  vars(): Record<string, number>;
}

/** Paths that get no validator: fingerprinted files are cached for good and never asked for again, and a CPU
 *  profile is one large answer nobody asks for twice. */
const NEVER_REVALIDATED = ['/assets/', '/debug/'];

/** The request handler for everything that is not the socket. */
export function createSite(parts: SiteParts): Hono<{ Bindings: HttpBindings }> {
  const app = createApp({
    config: config.kit,
    log: rootLog,
    identity: parts.identity,
    runtime: parts.runtime,
    staticDir: config.serveStatic ? config.staticDir : '',
    frameAncestors: config.frameAncestors,
    notReady: parts.notReady,
    vars: parts.vars,
  });
  app.route('/', uploadRoutes());

  // The kit tells browsers to check the page and every file outside /assets/ with the server each time, but
  // sends nothing to check them against, so each visit would download them all again. Lanternfall's sprites,
  // sounds and maps live outside /assets/ (about 3 MB in 350 files, loaded by manifest path): an ETag makes
  // the check a 304. This belongs in the kit's static handler; when the kit has it, delete this wrapper.
  const validate = etag({ weak: true });
  const site = new Hono<{ Bindings: HttpBindings }>();
  site.use(async (c, next) => {
    // a Range answer is part of a file: a digest of it would not name the file
    const whole = c.req.header('range') === undefined;
    const revalidated = !NEVER_REVALIDATED.some((prefix) => c.req.path.startsWith(prefix));
    return whole && revalidated ? validate(c, next) : next();
  });
  site.route('/', app);
  return site;
}
