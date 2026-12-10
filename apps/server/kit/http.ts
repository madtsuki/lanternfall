// The HTTP side every game server has, in one place: request ids, security headers, a span and a
// log line per request, health and readiness, version, the admin-only debug routes, the signed-in
// player, and the built game as static files. A game adds its own routes to the app it gets back.
import { serveStatic } from '@hono/node-server/serve-static';
import { httpInstrumentationMiddleware } from '@hono/otel';
import { Hono } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';
import { etag } from 'hono/etag';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { existsSync } from 'node:fs';
import type { KitConfig } from './env.ts';
import type { Identity, IdentityProvider } from './identity.ts';
import type { Logger } from './log.ts';
import type { Challenge } from './challenge.ts';
import { cpuProfile, MAX_PROFILE_SECONDS } from './profile.ts';
import type { Runtime } from './runtime.ts';

export interface AppOptions {
  config: KitConfig;
  log: Logger;
  identity: IdentityProvider;
  /** The check that a person is asking, when the game has one. The page reads it at `/api/challenge`. */
  challenge?: Challenge;
  runtime: Runtime;
  /** Folder of the built client, or '' to serve none. */
  staticDir: string;
  /**
   * Who may show the game in a frame, as a CSP `frame-ancestors` value. `'self'` unless a portal
   * that embeds the game is named: a decision per game, written in its threat model.
   */
  frameAncestors: string;
  /** Null when the server can take new players; otherwise a short reason, such as "draining". */
  notReady(): string | null;
  /** The game's own numbers for `/debug/vars` (rooms, connections…). Counts only, no ids. */
  vars(): Record<string, number>;
}

export interface AppEnv {
  Variables: { requestId: string; identity: Identity | null };
}

/** Paths that are asked for constantly and say nothing: no span and no log line for them. */
const QUIET = new Set(['/healthz', '/readyz']);

/** Requests worth an info line each. Everything else is a file of the built game. */
const NOTED = ['/api/', '/debug/', '/version'];

export function createApp(options: AppOptions): Hono<AppEnv> {
  const { config, identity, runtime } = options;
  const log = options.log.child({ module: 'http' });
  const app = new Hono<AppEnv>();

  app.use(requestId());
  app.use(
    secureHeaders({
      xFrameOptions: false, // framing is decided by frame-ancestors below, which can name portals
      contentSecurityPolicy: { frameAncestors: [options.frameAncestors] },
      // the home site shows a game's images from another subdomain
      crossOriginResourcePolicy: 'same-site',
    }),
  );
  const instrument = httpInstrumentationMiddleware({
    serviceName: config.service,
    serviceVersion: config.version,
    // the path alone: a query string can carry a room code
    getUrlFull: (c) => new URL(c.req.url).pathname,
  });
  app.use(async (c, next) => {
    if (QUIET.has(c.req.path)) {
      return next();
    }
    const started = performance.now();
    await instrument(c, next);
    const line = {
      requestId: c.get('requestId'),
      method: c.req.method,
      // the path without its query string, which can carry a room code
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - started),
    };
    // a page load is dozens of file requests: those are debug, the rest are worth a line
    if (c.res.status >= 500) {
      log.error(line, 'request failed');
    } else if (!NOTED.some((prefix) => c.req.path.startsWith(prefix))) {
      log.debug(line, 'request');
    } else {
      log.info(line, 'request');
    }
  });

  app.onError((error, c) => {
    // a refusal a middleware chose (401 from the admin check) is an answer, not a failure
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    log.error({ err: error, requestId: c.get('requestId') }, 'handler threw');
    return c.json({ error: 'internal', requestId: c.get('requestId') }, 500);
  });

  // liveness: the process answers. Restart it when this fails.
  app.get('/healthz', (c) => c.json({ ok: true, version: config.version }));
  // readiness: it can take new players. Stop routing to it when this fails; do not restart it.
  app.get('/readyz', (c) => {
    const reason = options.notReady();
    return reason === null ? c.json({ ok: true }) : c.json({ ok: false, reason }, 503);
  });
  app.get('/version', (c) =>
    c.json({ service: config.service, version: config.version, commit: config.commit }),
  );

  // who the page is talking as: a guest until madtsuki.com vouches for an account
  app.get('/api/me', async (c) => {
    const who = await identity.identify(c.req.raw.headers);
    c.header('cache-control', 'no-store');
    return c.json(who ?? { kind: 'guest' });
  });

  // whether opening a room needs a token from a challenge widget, and the public key to show it
  app.get('/api/challenge', (c) => {
    c.header('cache-control', 'no-store');
    // a page served from another origin than its rooms may read this: it holds nothing private
    c.header('access-control-allow-origin', '*');
    return c.json(options.challenge?.forPage ?? { provider: null });
  });

  if (config.adminToken !== '') {
    app.use('/debug/*', bearerAuth({ token: config.adminToken }));
    app.get('/debug/vars', (c) => c.json({ ...runtime.stats(), ...options.vars() }));
    app.get('/debug/profile', async (c) => {
      const asked = Number(c.req.query('seconds') ?? 10);
      const seconds = Number.isFinite(asked)
        ? Math.min(MAX_PROFILE_SECONDS, Math.max(1, asked))
        : 10;
      log.warn({ seconds }, 'cpu profile started');
      const profile = await cpuProfile(seconds);
      if (profile === null) {
        return c.json({ error: 'a profile is already running' }, 409);
      }
      c.header('content-disposition', `attachment; filename="${config.service}.cpuprofile"`);
      return c.body(profile, 200, { 'content-type': 'application/json' });
    });
  }

  // Without a token the debug routes do not exist, and with one an unknown debug path is not a
  // link into the game: neither may fall through to the page below and answer 200.
  app.all('/debug/*', (c) => c.json({ error: 'not_found', requestId: c.get('requestId') }, 404));

  if (options.staticDir !== '' && existsSync(options.staticDir)) {
    // built files carry a content hash in their name: they never change, so cache them for good
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.ok) {
        c.header('cache-control', 'public, max-age=31536000, immutable');
      }
    });
    // Files without a hash in their name (the page, icons, a game's sprites and sounds) are
    // checked each time, so they need something to check against: a tag of the bytes, and 304
    // when the browser already has them. A ranged answer is a part of a file and gets none.
    const revalidate = etag();
    app.use('/*', (c, next) => {
      const whole = c.req.header('range') === undefined;
      return whole && !c.req.path.startsWith('/assets/') ? revalidate(c, next) : next();
    });
    // everything else, the page above all, is checked with the server each time: the page is
    // what names the new files after a release
    app.use('/*', async (c, next) => {
      await next();
      if (c.res.ok && !c.res.headers.has('cache-control')) {
        c.header('cache-control', 'no-cache');
      }
    });
    app.use('/*', serveStatic({ root: options.staticDir }));
    // a path that is no file is a link into the game: answer with the page
    app.get('/*', serveStatic({ root: options.staticDir, path: 'index.html' }));
  }

  return app;
}
