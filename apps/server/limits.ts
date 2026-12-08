// Rate limits for the relay (rate-limiter-flexible, in memory). Addresses are only ever keys in these limiters:
// never logged, never written to a match log (AGENTS.md §6).
import type { IncomingMessage } from 'node:http';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { config } from './config';

/** wrong room codes one address may try a minute (guessing codes) */
export const WRONG_CODES_PER_ADDRESS = 120;

export const wrongCodesPerAddress = new RateLimiterMemory({ points: WRONG_CODES_PER_ADDRESS, duration: 60 });
export const uploadsPerAddress = new RateLimiterMemory({ points: config.uploadsPerAddress, duration: 600 });
/** logs of matches whose last screen left: one address cannot fill the disk by opening and closing rooms */
export const abandonedLogsPerAddress = new RateLimiterMemory({ points: 12, duration: 600 });
/** each report saves the whole match so far: one every few seconds per player is plenty */
export const reportsPerConnection = new RateLimiterMemory({ points: 1, duration: 5 });
/** screens send their clock four times a second; more only makes the relay step faster than anyone plays */
export const clocksPerConnection = new RateLimiterMemory({ points: 20, duration: 1 });

/** a limiter for every message of a connection: `rate` a second */
export function messageLimiter(rate: number): RateLimiterMemory {
  return new RateLimiterMemory({ points: rate, duration: 1 });
}

/** counts one more for `key`: false when that is over the limit */
export async function allowed(limiter: RateLimiterMemory, key: string | number): Promise<boolean> {
  try {
    await limiter.consume(key);
    return true;
  } catch (rejection) {
    // the limiter rejects with its result when the key is over the limit, and with an Error when it is broken
    if (rejection instanceof Error) throw rejection;
    return false;
  }
}

/** true when `key` has already used up the limit (nothing is counted) */
export async function exhausted(limiter: RateLimiterMemory, key: string | number): Promise<boolean> {
  const used = await limiter.get(key);
  return used !== null && used.consumedPoints >= limiter.points;
}

/** forget a connection's counters when it closes */
export function forget(key: string | number, ...limiters: RateLimiterMemory[]): void {
  for (const limiter of limiters) void limiter.delete(key);
}

/** The address a request came from, for limits only.
 *  Hand-rolled: with TRUST_PROXY the one trusted hop is the last X-Forwarded-For entry, which is one line; a
 *  library (proxy-addr) adds a trust-list model this single-proxy deployment has no use for. */
export function addressOf(request: IncomingMessage): string {
  if (config.trustProxy) {
    const forwarded = String(request.headers['x-forwarded-for'] ?? '');
    const lastHop = forwarded.split(',').pop()?.trim();
    if (lastHop) return lastHop;
  }
  return request.socket.remoteAddress ?? '';
}
