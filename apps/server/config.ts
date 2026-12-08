// The relay's settings, read once from the environment.
//   PORT=8787 LOG_DIR=./logs LOG_MAX_MB=1024 LOG_KEEP_DAYS=30 STATIC_DIR=dist LAN_HOST=<this machine's LAN address>
// Limits (all optional): MAX_CONNS, MAX_CONNS_PER_IP, MAX_ROOMS, MSG_RATE (messages a second per connection),
// LOGS_PER_IP (uploads per 10 minutes), FRAME_ANCESTORS (CSP frame-ancestors; unset = any site may embed the game).
// Behind a reverse proxy every client has the proxy's address: set TRUST_PROXY=1 so per-address limits use the
// address the proxy reports (X-Forwarded-For).
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import { DEFAULT_ICE } from '../../src/net/p2p';
import type { IceServer } from '../../src/net/protocol';

/** a number above zero; anything else (unset, empty, a typo) means the default, so a bad setting cannot switch a limit off */
const positiveNumber = (fallback: number) => z.coerce.number().positive().catch(fallback);

const environmentSchema = z.object({
  // an empty PORT is 0: the system picks a free port
  PORT: z.coerce.number().int().min(0).max(65535).catch(8787),
  LOG_DIR: z.string().default('logs'),
  LOG_MAX_MB: positiveNumber(1024),
  LOG_KEEP_DAYS: positiveNumber(30),
  STATIC_DIR: z.string().default('dist'),
  LAN_HOST: z.string().default(''),
  ICE_SERVERS: z.string().default(''),
  MAX_CONNS: positiveNumber(4000),
  MAX_CONNS_PER_IP: positiveNumber(256),
  MAX_ROOMS: positiveNumber(2000),
  // a screen with ten local players sends about 700 messages a second
  MSG_RATE: positiveNumber(2000),
  LOGS_PER_IP: positiveNumber(60),
  TRUST_PROXY: z.string().default(''),
  FRAME_ANCESTORS: z.string().default(''),
});
const environment = environmentSchema.parse(process.env);

const iceUrl = z
  .string()
  .max(256)
  .regex(/^(stuns?|turns?):[^\s]+$/);
/** only the fields of RTCIceServer: the list goes to every client as it is */
const iceServerSchema = z.object({
  urls: z.union([iceUrl, z.array(iceUrl).min(1)]),
  username: z.string().max(512).optional().catch(undefined),
  credential: z.string().max(512).optional().catch(undefined),
});

/** STUN/TURN servers phones and screens use to open a direct WebRTC link (docs/GDD.md §12). ICE_SERVERS is a JSON
 *  array of RTCIceServer; '[]' keeps links to host candidates (same Wi-Fi only). */
function readIceServers(setting: string): IceServer[] {
  if (!setting) return DEFAULT_ICE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(setting);
  } catch {
    parsed = undefined;
  }
  if (parsed === null) return DEFAULT_ICE;
  if (!Array.isArray(parsed)) {
    console.warn('[relay] ICE_SERVERS is not a JSON array; using the default STUN server');
    return DEFAULT_ICE;
  }
  const servers: IceServer[] = [];
  for (const entry of parsed) {
    const result = iceServerSchema.safeParse(entry);
    if (result.success) servers.push(result.data);
  }
  const dropped = parsed.length - servers.length;
  if (dropped)
    console.warn(`[relay] ICE_SERVERS: ${dropped} entries are not STUN/TURN servers and were dropped`);
  return servers;
}

/** This machine's address on the local network, so a party screen opened at localhost can show phones a QR code
 *  they can reach. Inside a container the detected address is the container's own, which phones cannot reach. */
function detectLanAddress(): string {
  if (existsSync('/.dockerenv')) return '';
  const addresses: string[] = [];
  for (const networkInterface of Object.values(networkInterfaces())) {
    for (const info of networkInterface ?? []) {
      if (info.family === 'IPv4' && !info.internal) addresses.push(info.address);
    }
  }
  const home = addresses.find((address) => /^(192\.168|10)\./.test(address));
  const other = addresses.find((address) => /^172\.(1[6-9]|2\d|3[01])\./.test(address));
  return home ?? other ?? addresses[0] ?? '';
}

const staticDir = resolve(environment.STATIC_DIR);

export const config = {
  port: environment.PORT,
  logDir: environment.LOG_DIR,
  /** logs older than this go, then the oldest until all of them fit in maxBytes */
  retention: {
    maxBytes: environment.LOG_MAX_MB * (1 << 20),
    maxAgeMs: environment.LOG_KEEP_DAYS * 86_400_000,
  },
  /** the built web app to serve */
  staticDir,
  /** false when there is no built app (dev: vite serves the pages) */
  serveStatic: existsSync(join(staticDir, 'index.html')),
  lanAddress: environment.LAN_HOST || detectLanAddress(),
  iceServers: readIceServers(environment.ICE_SERVERS),
  maxConnections: environment.MAX_CONNS,
  maxConnectionsPerAddress: environment.MAX_CONNS_PER_IP,
  maxRooms: environment.MAX_ROOMS,
  /** messages a second one connection may send */
  messageRate: environment.MSG_RATE,
  /** log uploads one address may send in ten minutes */
  uploadsPerAddress: environment.LOGS_PER_IP,
  trustProxy: /^(1|true|yes)$/i.test(environment.TRUST_PROXY),
  frameAncestors: environment.FRAME_ANCESTORS.replace(/[^\w '*:./-]/g, ''),
  /** the largest log upload, in bytes */
  maxUploadBytes: 4 << 20,
};
