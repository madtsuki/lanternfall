// The relay's own HTTP route, added to the kit's app (kit/http.ts answers health, readiness, version, the debug
// routes and the built site): opt-in log uploads at POST /logs (AGENTS.md §6).
import { randomBytes } from 'node:crypto';
import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import * as z from 'zod';
import { config } from './config';
import { addressOf, allowed, uploadsPerAddress } from './limits';
import { saveLog, timestamp } from './logs';

const logHeaderSchema = z.object({ t: z.literal('header') });
const nameMarkerSchema = z.looseObject({
  t: z.literal('marker'),
  kind: z.enum(['takeover', 'release']),
});

/** A screen's log may name who took a slot over (the note of a takeover/release marker): names are not kept on
 *  the server. */
function scrubNames(text: string): string {
  const scrubLine = (line: string): string => {
    if (!line.includes('"marker"')) return line;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return line; // not JSON: kept as it is
    }
    const marker = nameMarkerSchema.safeParse(parsed);
    if (!marker.success || !('note' in marker.data)) return line;
    const { note: _name, ...withoutName } = marker.data;
    return JSON.stringify(withoutName);
  };
  return text.split('\n').map(scrubLine).join('\n');
}

function isMatchLog(text: string): boolean {
  const firstLine = text.slice(0, text.indexOf('\n'));
  try {
    return logHeaderSchema.safeParse(JSON.parse(firstLine)).success;
  } catch {
    return false;
  }
}

/** `POST /logs`: a finished match's log from a player who chose to share it. */
export function uploadRoutes(): Hono<{ Bindings: HttpBindings }> {
  const routes = new Hono<{ Bindings: HttpBindings }>();
  // the page may come from another origin than the relay (the dev server, a static host): any origin may
  // upload, and nothing here reads a cookie
  routes.use(
    '/logs',
    cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'], allowHeaders: ['Content-Type'] }),
  );
  routes.post(
    '/logs',
    // an upload writes to disk: the address is counted before any of the body is read
    async (c, next) => {
      if (await allowed(uploadsPerAddress, addressOf(c.env.incoming))) return next();
      return c.json({ error: 'too many uploads' }, 429, { 'Retry-After': '600', Connection: 'close' });
    },
    bodyLimit({
      maxSize: config.maxUploadBytes,
      onError: (c) => c.json({ error: 'too big' }, 413),
    }),
    async (c) => {
      const text = await c.req.text();
      if (!isMatchLog(text)) return c.json({ error: 'not a match log' }, 400);
      const id = `${timestamp()}-${randomBytes(3).toString('hex')}`;
      const saved = await saveLog('uploads', id, scrubNames(text));
      if (!saved) return c.json({ error: 'logs are not being kept' }, 503);
      return c.json({ id });
    },
  );
  return routes;
}
