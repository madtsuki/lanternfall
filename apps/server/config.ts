// The relay's settings, read once from the environment when the relay starts; nothing reads `process.env` later.
// The settings every madtsuki game server shares (PORT, LOG_LEVEL, LOG_FORMAT, TRUST_PROXY,
// SHUTDOWN_GRACE_SECONDS, ADMIN_TOKEN, OTEL_*) are read by the kit (kit/env.ts); the rest are the game's own:
//   FRAME_ANCESTORS='self' LOG_DIR=./logs LOG_RETENTION_DAYS=30 LOG_MAX_MB=1024 STATIC_DIR=dist
//   LAN_HOST=<this machine's LAN address> ICE_SERVERS=<JSON array of RTCIceServer>
// Limits (all optional): MAX_CONNS, MAX_CONNS_PER_IP, MAX_ROOMS, MAX_ROOMS_PER_IP, MSG_RATE (messages a second per connection),
// LOGS_PER_IP (uploads per 10 minutes).
// A number that is not finite and above zero (unset, empty, a typo) is the default, so a bad setting cannot
// switch a limit off. Operators' notes: README.md.
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import { DEFAULT_ICE } from '../../src/net/p2p';
import type { IceServer } from '../../src/net/protocol';
import { APP_VERSION, GIT_COMMIT } from '../../src/version';
import { loadKitConfig, positive, type KitConfig } from './kit/index';

const DAY_MS = 86_400_000;
/** Rooms one relay holds unless the operator says otherwise. The relay steps every room in play at 60 Hz on one
 *  core. A room of bots, the dearest kind, takes 0.37% to 0.52% of a fast laptop core (tools/dev/room-cost.ts,
 *  2026-12-10), so 100 of them is half of that core and most of a small cloud one; rooms of people cost less. The
 *  old 2000 was a guess some twenty times past that: every room would have run late long before the cap said full. */
const MAX_ROOMS = 100;
/** How long a stop waits for matches in play unless the operator says otherwise. A match runs 2 to 6 minutes (its
 *  median is about 2 to 4, docs/GDD.md §7), so the shared 20 s would cut nearly every match a deploy finds. Four
 *  minutes lets most of them finish; the relay still leaves the moment none is left. */
const STOP_GRACE_SECONDS = 240;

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

interface IceSetting {
  servers: IceServer[];
  /** ICE_SERVERS was set but is not a JSON array: the default is used */
  notAList: boolean;
  /** entries that are not STUN/TURN servers and were left out */
  dropped: number;
}

/** STUN/TURN servers phones and screens use to open a direct WebRTC link (docs/GDD.md §12). ICE_SERVERS is a JSON
 *  array of RTCIceServer; '[]' keeps links to host candidates (same Wi-Fi only). */
function readIceServers(setting: string): IceSetting {
  if (!setting) return { servers: DEFAULT_ICE, notAList: false, dropped: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(setting);
  } catch {
    parsed = undefined;
  }
  if (parsed === null) return { servers: DEFAULT_ICE, notAList: false, dropped: 0 };
  if (!Array.isArray(parsed)) return { servers: DEFAULT_ICE, notAList: true, dropped: 0 };
  const servers: IceServer[] = [];
  for (const entry of parsed) {
    const result = iceServerSchema.safeParse(entry);
    if (result.success) servers.push(result.data);
  }
  return { servers, notAList: false, dropped: parsed.length - servers.length };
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

export interface RelayConfig {
  /** what every madtsuki game server shares: logging, telemetry, the stop grace, the admin token */
  kit: KitConfig;
  port: number;
  /** who may show the game in a frame (CSP `frame-ancestors`); naming a portal is a decision (docs/GDD.md §12) */
  frameAncestors: string;
  logDir: string;
  /** logs older than maxAgeMs go, then the oldest until all of them fit in maxBytes */
  retention: { maxBytes: number; maxAgeMs: number };
  /** LOG_KEEP_DAYS, the old name of LOG_RETENTION_DAYS, is what set the retention period */
  oldRetentionName: boolean;
  /** the built web app to serve */
  staticDir: string;
  /** false when there is no built app (dev: vite serves the pages) */
  serveStatic: boolean;
  lanAddress: string;
  iceServers: IceServer[];
  iceServersNotAList: boolean;
  iceServersDropped: number;
  maxConnections: number;
  maxConnectionsPerAddress: number;
  /** the most rooms one address may have open, so one machine cannot take every room */
  maxRoomsPerAddress: number;
  maxRooms: number;
  /** messages a second one connection may send */
  messageRate: number;
  /** log uploads one address may send in ten minutes */
  uploadsPerAddress: number;
  /** take the client address from X-Forwarded-For: only behind exactly one proxy that appends to it */
  trustProxy: boolean;
  /** the largest log upload, in bytes */
  maxUploadBytes: number;
}

/** The relay's settings from `env`. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const kit = loadKitConfig(env, {
    service: 'lanternfall',
    version: APP_VERSION,
    commit: GIT_COMMIT,
    port: 8787,
    shutdownGraceSeconds: STOP_GRACE_SECONDS,
  });
  const staticDir = resolve(env.STATIC_DIR || 'dist');
  const ice = readIceServers(env.ICE_SERVERS ?? '');
  // LOG_KEEP_DAYS was this setting's name before the shared one: a deploy that still sets it keeps its period
  const keepDays = positive(env.LOG_RETENTION_DAYS, positive(env.LOG_KEEP_DAYS, 30));
  return {
    kit,
    port: kit.port,
    // only what a frame-ancestors value is made of: the setting goes into a response header
    frameAncestors: (env.FRAME_ANCESTORS || "'self'").replace(/[^\w '*:./-]/g, ''),
    logDir: env.LOG_DIR || 'logs',
    retention: {
      maxBytes: positive(env.LOG_MAX_MB, 1024) * (1 << 20),
      maxAgeMs: keepDays * DAY_MS,
    },
    oldRetentionName: !env.LOG_RETENTION_DAYS && Boolean(env.LOG_KEEP_DAYS),
    staticDir,
    serveStatic: existsSync(join(staticDir, 'index.html')),
    lanAddress: env.LAN_HOST || detectLanAddress(),
    iceServers: ice.servers,
    iceServersNotAList: ice.notAList,
    iceServersDropped: ice.dropped,
    maxConnections: positive(env.MAX_CONNS, 4000),
    maxConnectionsPerAddress: positive(env.MAX_CONNS_PER_IP, 256),
    maxRoomsPerAddress: positive(env.MAX_ROOMS_PER_IP, 8),
    maxRooms: positive(env.MAX_ROOMS, MAX_ROOMS),
    // a screen with ten local players sends about 700 messages a second
    messageRate: positive(env.MSG_RATE, 2000),
    uploadsPerAddress: positive(env.LOGS_PER_IP, 60),
    trustProxy: kit.trustProxy,
    maxUploadBytes: 4 << 20,
  };
}

/** this process's settings: read here, once, and imported wherever they are needed */
export const config = loadConfig();
