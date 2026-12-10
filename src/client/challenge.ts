// The check that a person is opening a room, when the server asks for one (Cloudflare Turnstile).
// Nothing here is loaded unless the server says so: a server with no keys set costs one small
// request and no third-party script.

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** How long the widget gets, a person's puzzle included, before the room is asked for without it. */
const SOLVE_TIMEOUT_MS = 60_000;

interface Turnstile {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      appearance: 'interaction-only';
      callback(token: string): void;
      'error-callback'(): void;
    },
  ): string;
  remove(widget: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

function siteKeyOf(answer: unknown): string | null {
  if (answer === null || typeof answer !== 'object') {
    return null;
  }
  const provider = 'provider' in answer ? answer.provider : null;
  const siteKey = 'siteKey' in answer ? answer.siteKey : null;
  return provider === 'turnstile' && typeof siteKey === 'string' ? siteKey : null;
}

let loading: Promise<Turnstile> | null = null;

function loadWidget(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.addEventListener('load', () => {
      if (window.turnstile === undefined) {
        reject(new Error('the challenge script loaded without its widget'));
        return;
      }
      resolve(window.turnstile);
    });
    script.addEventListener('error', () => {
      // a later try loads it again: a blocker may have been switched off since
      loading = null;
      script.remove();
      reject(new Error('the challenge script did not load'));
    });
    document.head.append(script);
  });
  return loading;
}

function solve(turnstile: Turnstile, siteKey: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    // the widget shows itself only when it needs the person to do something
    const holder = document.createElement('div');
    holder.className = 'fixed inset-x-0 bottom-6 z-50 flex justify-center';
    document.body.append(holder);
    let widget: string | null = null;
    const finish = (token: string | undefined): void => {
      clearTimeout(timer);
      if (widget !== null) {
        turnstile.remove(widget);
      }
      holder.remove();
      resolve(token);
    };
    const timer = setTimeout(() => finish(undefined), SOLVE_TIMEOUT_MS);
    widget = turnstile.render(holder, {
      sitekey: siteKey,
      appearance: 'interaction-only',
      callback: (token) => finish(token),
      'error-callback': () => finish(undefined),
    });
  });
}

/** Where the relay behind this socket address says whether it wants a challenge. */
function challengeUrl(relayUrl: string): string {
  const url = new URL('/api/challenge', relayUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  return url.href;
}

/**
 * A token to send with a request to open a room. Undefined when the server asks for none, and
 * also when none could be had (the script was blocked, the widget failed): the server then
 * refuses the room with `challenge`, and that refusal is what the player is told about.
 */
export async function challengeToken(relayUrl: string): Promise<string | undefined> {
  try {
    const response = await fetch(challengeUrl(relayUrl), { cache: 'no-store' });
    const siteKey = siteKeyOf(await response.json());
    if (siteKey === null) {
      return undefined;
    }
    return await solve(await loadWidget(), siteKey);
  } catch {
    // no relay at that address, or no way to reach the provider
    return undefined;
  }
}
