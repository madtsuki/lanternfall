// Stopping well. A container runtime sends SIGTERM and kills the process a few seconds later;
// Node as PID 1 ignores the signal unless something listens. This listens, gives the server its
// grace to finish, and makes sure the process ends either way.
import type { Logger } from './log.ts';

/** Extra time, past the grace, before the process is ended whatever is still running. */
const HARD_STOP_MS = 5_000;

export interface Lifecycle {
  log: Logger;
  graceMs: number;
  /** Finish what is in flight, within `graceMs`, then release everything. */
  stop(graceMs: number): Promise<void>;
}

export function stopOnSignal({ log, graceMs, stop }: Lifecycle): void {
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    log.info({ signal, graceSeconds: graceMs / 1000 }, 'stopping');
    setTimeout(() => {
      log.error('stop took too long; exiting');
      process.exit(1);
    }, graceMs + HARD_STOP_MS).unref();
    void stop(graceMs).then(
      () => process.exit(0),
      (error: unknown) => {
        log.error({ err: error }, 'stop failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // a rejection nobody awaited is a bug worth a line and a stack; the server keeps running
  process.on('unhandledRejection', (error) => {
    log.error({ err: error }, 'unhandled rejection');
  });
  // after an uncaught exception the state is unknown: say so and leave, the runtime restarts us
  process.on('uncaughtException', (error) => {
    log.fatal({ err: error }, 'uncaught exception');
    setTimeout(() => process.exit(1), 100).unref();
  });
}
