// A check that a person, not a script, is asking. Off unless the operator names a provider and its
// keys, and then only where a game asks for it: opening a room, never joining or playing one. It
// pairs with the limits per address: those stop one machine, this slows many.
//
// The providers here share one shape. The page gets a token from the provider's widget and sends
// it with the request; this posts the secret key and the token to the provider's verify address
// and reads `success` from the answer. An operator picks one by name, and may point either address
// somewhere else: a provider's regional address, or a service of their own that speaks the same
// call. The player's address is not sent along, and neither the token nor the address reaches a
// log line.
import type { KitConfig } from './env.ts';
import type { Logger } from './log.ts';
import { meter } from './telemetry.ts';

/** Where each provider verifies a token and serves its widget. */
export const CHALLENGE_PROVIDERS = {
  turnstile: {
    verifyUrl: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    scriptUrl: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
  },
  hcaptcha: {
    verifyUrl: 'https://api.hcaptcha.com/siteverify',
    scriptUrl: 'https://js.hcaptcha.com/1/api.js',
  },
  // reCAPTCHA v2, the invisible widget. v3 answers a score, not a yes or no, and is not handled.
  recaptcha: {
    verifyUrl: 'https://www.google.com/recaptcha/api/siteverify',
    scriptUrl: 'https://www.google.com/recaptcha/api.js',
  },
} as const;

export type ChallengeProvider = keyof typeof CHALLENGE_PROVIDERS;

export function isChallengeProvider(name: string): name is ChallengeProvider {
  return Object.hasOwn(CHALLENGE_PROVIDERS, name);
}

/** How long the provider gets to answer before the request is let through unchecked. */
const VERIFY_TIMEOUT_MS = 5_000;
/** Well past the longest token a provider issues (Turnstile states 2048). A longer one is not asked about. */
export const MAX_CHALLENGE_TOKEN_LENGTH = 8192;

/** What the page needs to show the widget. No secret is in it. */
export type ChallengeForPage =
  { provider: ChallengeProvider; siteKey: string; scriptUrl: string } | { provider: null };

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

/** A web address an operator typed, or '' when it is not one. */
function webAddress(value: string): string {
  return URL.canParse(value) && /^https?:$/.test(new URL(value).protocol) ? value : '';
}

export function createChallenge(config: KitConfig, parent: Logger, post: Post = fetch): Challenge {
  const log = parent.child({ module: 'challenge' });
  const { provider, siteKey, secretKey } = config.challenge;
  const known = isChallengeProvider(provider) ? provider : null;
  const required = known !== null && siteKey !== '' && secretKey !== '';
  const asked = provider !== '' || siteKey !== '' || secretKey !== '';
  if (!required && asked) {
    // half a setting would lock every player out, or check nothing while looking set
    log.warn(
      { providers: Object.keys(CHALLENGE_PROVIDERS) },
      'challenge needs CHALLENGE_PROVIDER, CHALLENGE_SITE_KEY and CHALLENGE_SECRET_KEY: it is off',
    );
  }
  const defaults = CHALLENGE_PROVIDERS[known ?? 'turnstile'];
  const verifyUrl = webAddress(config.challenge.verifyUrl) || defaults.verifyUrl;
  const scriptUrl = webAddress(config.challenge.scriptUrl) || defaults.scriptUrl;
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
      // a form, not JSON: the one body every provider takes
      const response = await post(verifyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: secretKey, response: token }).toString(),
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
    forPage: required ? { provider: known, siteKey, scriptUrl } : { provider: null },
    passes,
  };
}
