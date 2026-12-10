// Structured logs: one JSON object per line on stdout, which is what Docker and every log shipper
// expect. With telemetry on, each line also carries the trace it was written in and is exported
// over OTLP.
//
// Rules for a log line (playbook server.md):
//  - the message is a short constant phrase; what varies goes in the object
//  - ids and enumerated values only: never an address, a name or anything a player typed
//  - errors go in `err`, so the stack is kept
//  - one root logger, made at start and passed down; a module takes `log.child({ module })`
import { trace } from '@opentelemetry/api';
import { pino, type DestinationStream, type Logger } from 'pino';
import type { KitConfig } from './env.ts';
import { exportLogLine } from './telemetry.ts';

export type { Logger };

/** Fields that must never leave the process, whoever logs them by mistake. */
const REDACTED = [
  'address',
  'ip',
  'note',
  'name',
  'token',
  'cookie',
  'authorization',
  '*.address',
  '*.ip',
  '*.note',
  '*.name',
  '*.token',
  '*.cookie',
  '*.authorization',
];

async function destination(
  config: KitConfig,
  write: (line: string) => void,
): Promise<DestinationStream> {
  if (config.logFormat === 'pretty') {
    try {
      // a development dependency, left out of the bundled server: absent there, JSON is used
      const pretty = await import('pino-pretty');
      return pretty.default({ colorize: true });
    } catch {
      // fall through
    }
  }
  return {
    write(line: string): void {
      write(line);
      exportLogLine(line);
    },
  };
}

/** `write` receives each finished line; it is stdout unless a test wants to read the lines. */
export async function createLogger(
  config: KitConfig,
  write: (line: string) => void = (line) => process.stdout.write(line),
): Promise<Logger> {
  return pino(
    {
      level: config.logLevel,
      base: { service: config.service, version: config.version },
      redact: { paths: REDACTED, remove: true },
      // ties a line to the request or match it was written in
      mixin() {
        const context = trace.getActiveSpan()?.spanContext();
        return context === undefined ? {} : { trace_id: context.traceId, span_id: context.spanId };
      },
    },
    await destination(config, write),
  );
}
