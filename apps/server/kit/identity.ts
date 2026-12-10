// Who is on the other end of a request or socket.
//
// Today every player is a guest: a random id their browser made. madtsuki.com will issue a signed
// session shared by every game subdomain; when it does, a provider that reads it replaces
// `guestsOnly` here and nothing else in a game server changes. A game must work for guests either
// way: an account adds a stable id across devices, never a requirement to sign in.

import type { IncomingMessage } from 'node:http';

export interface Identity {
  /** `account` once madtsuki.com vouches for the player; `guest` otherwise. */
  kind: 'account';
  /** The madtsuki account id: stable, random, never a name or an email. */
  id: string;
}

export interface IdentityProvider {
  /**
   * The signed-in account behind these request headers (an HTTP request or a WebSocket upgrade),
   * or null for a guest. Never throws: a bad or expired session is a guest.
   */
  identify(headers: Headers): Promise<Identity | null>;
}

/** Until madtsuki.com issues sessions, everyone is a guest. */
export const guestsOnly: IdentityProvider = {
  identify: () => Promise.resolve(null),
};

/** The headers of a Node request, such as a WebSocket upgrade, in the form a provider reads. */
export function headersOf(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) {
      headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
  }
  return headers;
}
