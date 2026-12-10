// Settings every madtsuki game server reads from the environment, the same names in every game.
// Nothing here knows which game it is: the game passes its name, version and default port.

/** A number setting that is not finite and positive falls back, so a typo cannot switch a limit off. */
export function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** On only for `1` or `true`. Anything else, a typo included, is off. */
export function flag(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

export interface TelemetryConfig {
  /** OpenTelemetry is off unless `OTEL_ENABLED` is on. Off costs nothing. */
  enabled: boolean;
  /** OTLP over HTTP, without the `/v1/...` part. */
  endpoint: string;
  headers: Record<string, string>;
  /** Fraction of traces kept, 0 to 1. */
  sampleRate: number;
  metricIntervalMs: number;
}

export interface KitConfig {
  /** The game's slug: the service name in logs, traces and metrics. */
  service: string;
  version: string;
  commit: string;
  port: number;
  logLevel: LogLevel;
  /** `json` for machines (the default), `pretty` for a person at a terminal. */
  logFormat: 'json' | 'pretty';
  /**
   * Trust X-Forwarded-For. Only behind exactly one proxy that appends to it: the last entry is the
   * one that proxy wrote, and everything before it is the client's word.
   */
  trustProxy: boolean;
  /** How long a stop waits for matches in play before it ends them. */
  shutdownGraceMs: number;
  /** Bearer token for `/debug/*`. Empty means those routes do not exist. */
  adminToken: string;
  /**
   * Keys for the check that a person is asking (Cloudflare Turnstile). It is on only when both are
   * set. The site key is public; the secret key never leaves the server.
   */
  challenge: { siteKey: string; secretKey: string };
  telemetry: TelemetryConfig;
}

export interface KitDefaults {
  service: string;
  version: string;
  commit: string;
  port: number;
  /**
   * Seconds a stop waits for matches in play when the operator names none. A game picks it from
   * how long its matches run; 20 when it does not say.
   */
  shutdownGraceSeconds?: number;
}

/** `key=value,key2=value2`, values percent-decoded: the OTEL_EXPORTER_OTLP_HEADERS format. */
export function parseHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const part of (raw ?? '').split(',')) {
    const at = part.indexOf('=');
    if (at <= 0) {
      continue;
    }
    const value = part.slice(at + 1).trim();
    try {
      headers[part.slice(0, at).trim()] = decodeURIComponent(value);
    } catch {
      headers[part.slice(0, at).trim()] = value;
    }
  }
  return headers;
}

export function loadKitConfig(env: NodeJS.ProcessEnv, defaults: KitDefaults): KitConfig {
  // a test run stays quiet unless it asks for logs
  const level = env.LOG_LEVEL ?? (process.env.NODE_TEST_CONTEXT === undefined ? 'info' : 'silent');
  const rate = Number(env.OTEL_TRACES_SAMPLE_RATE);
  return {
    service: env.OTEL_SERVICE_NAME ?? defaults.service,
    version: defaults.version,
    commit: defaults.commit,
    port: positive(env.PORT, defaults.port),
    logLevel: isLogLevel(level) ? level : 'info',
    logFormat: env.LOG_FORMAT === 'pretty' ? 'pretty' : 'json',
    trustProxy: flag(env.TRUST_PROXY),
    shutdownGraceMs:
      positive(env.SHUTDOWN_GRACE_SECONDS, positive(String(defaults.shutdownGraceSeconds), 20)) *
      1000,
    adminToken: env.ADMIN_TOKEN ?? '',
    challenge: {
      siteKey: (env.TURNSTILE_SITE_KEY ?? '').trim(),
      secretKey: (env.TURNSTILE_SECRET_KEY ?? '').trim(),
    },
    telemetry: {
      enabled: flag(env.OTEL_ENABLED),
      endpoint: (env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318')
        .replace(/\/$/, '')
        .replace(/\/v1\/(traces|metrics|logs)$/i, ''),
      headers: parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
      sampleRate:
        Number.isFinite(rate) && env.OTEL_TRACES_SAMPLE_RATE !== ''
          ? Math.min(1, Math.max(0, rate))
          : 1,
      metricIntervalMs: positive(env.OTEL_METRIC_EXPORT_INTERVAL, 30_000),
    },
  };
}
