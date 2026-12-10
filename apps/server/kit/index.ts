// The server kit: what every madtsuki game server shares, and nothing about any one game. Nothing
// in this folder imports from outside it, so it can move to a package unchanged.
export {
  CHALLENGE_PROVIDERS,
  createChallenge,
  isChallengeProvider,
  MAX_CHALLENGE_TOKEN_LENGTH,
  type Challenge,
  type ChallengeForPage,
  type ChallengeProvider,
} from './challenge.ts';
export { flag, loadKitConfig, positive, type KitConfig, type KitDefaults } from './env.ts';
export { createApp, type AppEnv, type AppOptions } from './http.ts';
export { guestsOnly, headersOf, type Identity, type IdentityProvider } from './identity.ts';
export { stopOnSignal } from './lifecycle.ts';
export { createLogger, type Logger } from './log.ts';
export { watchRuntime, type Runtime } from './runtime.ts';
export { meter, startTelemetry, tracer, withSpan, type Telemetry } from './telemetry.ts';
