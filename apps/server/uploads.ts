// The relay's HTTP side: GET /health, opt-in log uploads at POST /logs (AGENTS.md §6), and the built web app
// (dist/) served by sirv, so one process (or one Docker image) runs the whole game on one port.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import sirv from 'sirv';
import * as z from 'zod';
import { PROTOCOL } from '../../src/net/protocol';
import { APP_VERSION, GIT_COMMIT } from '../../src/version';
import { config } from './config';
import { addressOf, allowed, uploadsPerAddress } from './limits';
import { saveLog, timestamp } from './logs';

const logHeaderSchema = z.object({ t: z.literal('header') });
const nameMarkerSchema = z.looseObject({
  t: z.literal('marker'),
  kind: z.enum(['takeover', 'release']),
});

/** The headers every response carries.
 *  CORS is hand-rolled: it is three fixed headers for one public, credential-free API; the `cors` package's
 *  origin lists and credential handling have nothing to decide here. */
function setCommonHeaders(response: ServerResponse): void {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

/** The built site. sirv does MIME types, ETags, Range requests (audio on Safari), HEAD and path safety; it reads
 *  the folder once at start, so nothing outside it can be asked for. Unknown page paths get the game (SPA). */
const serveSite = config.serveStatic
  ? sirv(config.staticDir, {
      single: true,
      etag: true,
      setHeaders(response, pathname) {
        // vite's fingerprinted bundles never change under the same name; pages must always be fresh
        const fingerprinted = pathname.startsWith('/assets/');
        response.setHeader(
          'Cache-Control',
          fingerprinted ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
        // only who may frame the game: the pages use inline styles, Google Fonts and Pixi, so a full policy
        // belongs in their own <meta>
        if (config.frameAncestors) {
          response.setHeader('Content-Security-Policy', `frame-ancestors ${config.frameAncestors}`);
        }
      },
    })
  : undefined;

function notFound(response: ServerResponse): void {
  response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
}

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

/** The body of an upload, or undefined when it was too big (already answered with 413) or the client went away.
 *  Hand-rolled: the usual library (raw-body) pulls iconv-lite's encoding tables into the one-file relay bundle,
 *  and Node has no built-in size limit for a request body.
 *  Too big is answered at once and the rest of the body drains unread, up to a point: cutting the connection
 *  mid-upload would hide the answer from the client. */
function readUpload(request: IncomingMessage, response: ServerResponse): Promise<string | undefined> {
  const limit = config.maxUploadBytes;
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let received = 0;
    const refuse = () => {
      chunks.length = 0;
      if (!response.writableEnded) response.writeHead(413).end();
    };
    if (Number(request.headers['content-length']) > limit) refuse();
    request.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > limit) refuse();
      if (received > 4 * limit) request.destroy();
      if (!response.writableEnded) chunks.push(chunk);
    });
    request.on('end', () => {
      resolve(response.writableEnded ? undefined : Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', () => resolve(undefined));
    request.on('close', () => resolve(undefined));
  });
}

async function receiveLogUpload(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!(await allowed(uploadsPerAddress, addressOf(request)))) {
    response.writeHead(429, { 'Retry-After': '600', Connection: 'close' }).end('too many uploads');
    return;
  }
  const text = await readUpload(request, response);
  if (text === undefined) return;
  if (!isMatchLog(text)) {
    response.writeHead(400).end('not a match log');
    return;
  }
  const id = `${timestamp()}-${randomBytes(3).toString('hex')}`;
  const saved = await saveLog('uploads', id, scrubNames(text));
  if (!saved) {
    response.writeHead(503).end('logs are not being kept');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
}

/** The relay's request handler. `countRooms` feeds /health. */
export function createHttpHandler(countRooms: () => number) {
  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    setCommonHeaders(response);
    const { method, url } = request;
    if (method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }
    if (method === 'GET' && url === '/health') {
      const health = {
        ok: true,
        version: APP_VERSION,
        commit: GIT_COMMIT,
        protocol: PROTOCOL,
        rooms: countRooms(),
      };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(health));
      return;
    }
    if (method === 'POST' && url === '/logs') {
      await receiveLogUpload(request, response);
      return;
    }
    if (serveSite && (method === 'GET' || method === 'HEAD')) {
      serveSite(request, response, () => notFound(response));
      return;
    }
    response.writeHead(404).end();
  };
  return (request: IncomingMessage, response: ServerResponse): void => {
    route(request, response).catch(() => {
      // nothing a request does may take the relay down
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  };
}
