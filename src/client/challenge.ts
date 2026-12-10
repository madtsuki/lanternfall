// The check that a person is opening a room, when the server asks for one. The server names the
// provider (Cloudflare Turnstile, hCaptcha or Google reCAPTCHA v2), its public key and where its
// script lives. Nothing here is loaded unless the server says so: a server with no challenge set
// costs one small request and no third-party script.

/** How long the widget gets, a person's puzzle included, before the room is asked for without it. */
const SOLVE_TIMEOUT_MS = 60_000;
/** The name the provider's script calls when its widget can be drawn. */
const READY = 'challengeWidgetReady';

type Provider = 'turnstile' | 'hcaptcha' | 'recaptcha';

interface Asked {
  provider: Provider;
  siteKey: string;
  scriptUrl: string;
}

interface WidgetOptions {
  sitekey: string;
  callback(token: string): void;
  'error-callback'(): void;
  /** Turnstile: stay out of sight unless the person has to do something. */
  appearance?: 'interaction-only';
  /** hCaptcha and reCAPTCHA: no checkbox; the puzzle shows only if one is needed. */
  size?: 'invisible';
}

/** The part of a provider's widget this page uses. The three share it almost word for word. */
interface Widget {
  render(container: HTMLElement, options: WidgetOptions): string | number;
  /** hCaptcha and reCAPTCHA start on request; Turnstile starts when drawn. */
  execute?(widget: string | number): unknown;
  remove?(widget: string | number): void;
}

declare global {
  interface Window {
    turnstile?: Widget;
    hcaptcha?: Widget;
    grecaptcha?: Widget;
    challengeWidgetReady?: () => void;
  }
}

const GLOBALS = { turnstile: 'turnstile', hcaptcha: 'hcaptcha', recaptcha: 'grecaptcha' } as const;

function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && Object.hasOwn(GLOBALS, value);
}

function askedOf(answer: unknown): Asked | null {
  if (answer === null || typeof answer !== 'object') {
    return null;
  }
  const provider = 'provider' in answer ? answer.provider : null;
  const siteKey = 'siteKey' in answer ? answer.siteKey : null;
  const scriptUrl = 'scriptUrl' in answer ? answer.scriptUrl : null;
  if (!isProvider(provider) || typeof siteKey !== 'string' || typeof scriptUrl !== 'string') {
    return null;
  }
  return { provider, siteKey, scriptUrl };
}

let loading: Promise<Widget> | null = null;

function loadWidget(asked: Asked): Promise<Widget> {
  loading ??= new Promise<Widget>((resolve, reject) => {
    const source = new URL(asked.scriptUrl);
    // drawn by this page, when asked, and not wherever the script finds a marked element
    source.searchParams.set('render', 'explicit');
    source.searchParams.set('onload', READY);
    const script = document.createElement('script');
    window[READY] = () => {
      const widget = window[GLOBALS[asked.provider]];
      if (widget === undefined) {
        reject(new Error('the challenge script loaded without its widget'));
        return;
      }
      resolve(widget);
    };
    script.src = source.href;
    script.async = true;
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

function solve(widget: Widget, asked: Asked): Promise<string | undefined> {
  return new Promise((resolve) => {
    const holder = document.createElement('div');
    holder.className = 'fixed inset-x-0 bottom-6 z-50 flex justify-center';
    document.body.append(holder);
    let drawn: string | number | null = null;
    const finish = (token: string | undefined): void => {
      clearTimeout(timer);
      if (drawn !== null) {
        widget.remove?.(drawn);
      }
      holder.remove();
      resolve(token);
    };
    const timer = setTimeout(() => finish(undefined), SOLVE_TIMEOUT_MS);
    const quiet: Pick<WidgetOptions, 'appearance' | 'size'> =
      asked.provider === 'turnstile' ? { appearance: 'interaction-only' } : { size: 'invisible' };
    drawn = widget.render(holder, {
      sitekey: asked.siteKey,
      callback: (token) => finish(token),
      'error-callback': () => finish(undefined),
      ...quiet,
    });
    if (asked.provider !== 'turnstile') {
      void widget.execute?.(drawn);
    }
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
    const asked = askedOf(await response.json());
    if (asked === null) {
      return undefined;
    }
    return await solve(await loadWidget(asked), asked);
  } catch {
    // no relay at that address, or no way to reach the provider
    return undefined;
  }
}
