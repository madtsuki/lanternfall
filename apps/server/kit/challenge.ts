// A check that a person, not a script, is asking. Off unless the operator names a provider's keys,
// and then only where a game asks for it: opening a room, never joining or playing one. It pairs
// with the limits per address: those stop one machine, this slows many.
//
// The one provider is Cloudflare Turnstile. The page gets a token from the provider's widget and
// sends it with the request; this asks the provider whether the token is good. The player's
// address is not sent along, and neither the token nor the address reaches a log line.
import type { KitConfig } from './env.ts';
import type { Logger } from './log.ts';
import { meter } from './telemetry.ts';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** How long the provider gets to answer before the request is let through unchecked. */
const VERIFY_TIMEOUT_MS = 5_000;
/** The provider's own bound on a token. A longer one is not asked about. */
export const MAX_CHALLENGE_TOKEN_LENGTH = 2048;

/** What the page needs to show the widget. No secret is in it. */
export type ChallengeForPage = { provider: 'turnstile'; siteKey: string } | { provider: null };

export interface Challenge {
  /** True when a request that opens a room must carry a token. */
  readonly required: boolean;
  readonly forPage: ChallengeForPage;
  /**
   * Whether a request with this token may go ahead. Always true when no challenge is set. When
   * the provider cannot be reached the answer is also true: its outage must not be the game's,
   * and the limits per address still hold.
   */
  passes(token: string | undefined): Promise<boolean>;
}

/** A fetch, so a test can stand in for the provider. */
export type Post = (url: string, init: RequestInit) => Promise<Response>;

interface Verdict {
  success: boolean;
}

function isVerdict(value: unknown): value is Verdict {
  return value !== null && typeof value === 'object' && 'success' in value;
}

export function createChallenge(config: KitConfig, parent: Logger, post: Post = fetch): Challenge {
  const log = parent.child({ module: 'challenge' });
  const { siteKey, secretKey } = config.challenge;
  const required = siteKey !== '' && secretKey !== '';
  if (!required && (siteKey !== '' || secretKey !== '')) {
    // one key without the other would lock every player out, or check nothing while looking set
    log.warn('challenge needs both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY: it is off');
  }
  // a small fixed set of results: never a token, a key or an address
  const checks = meter().createCounter('game.challenge.checks', { unit: '{check}' });

  async function passes(token: string | undefined): Promise<boolean> {
    if (!required) {
      return true;
    }
    if (token === undefined || token === '' || token.length > MAX_CHALLENGE_TOKEN_LENGTH) {
      checks.add(1, { result: 'missing' });
      return false;
    }
    try {
      const response = await post(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: secretKey, response: token }),
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
      const verdict: unknown = await response.json();
      if (!isVerdict(verdict)) {
        throw new Error('the provider answered without a verdict');
      }
      checks.add(1, { result: verdict.success ? 'passed' : 'failed' });
      return verdict.success;
    } catch (error) {
      checks.add(1, { result: 'unreachable' });
      log.warn({ err: error }, 'challenge provider unreachable: request let through');
      return true;
    }
  }

  return {
    required,
    forPage: required ? { provider: 'turnstile', siteKey } : { provider: null },
    passes,
  };
}
