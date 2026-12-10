// How the process itself is doing. A game server is a loop that must keep its beat: when the event
// loop is late, every room is late, so the loop's delay is the first number to look at.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { meter } from './telemetry.ts';

export interface RuntimeStats {
  uptimeSeconds: number;
  rssBytes: number;
  heapUsedBytes: number;
  /** Event loop delay since the last metric export (since start with telemetry off), in ms. */
  loopDelayMs: { p50: number; p99: number; max: number };
  /** Share of time the loop was busy, 0 to 1, since the last read. */
  loopUtilization: number;
}

export interface Runtime {
  stats(reset?: boolean): RuntimeStats;
  stop(): void;
}

const NS_PER_MS = 1e6;

export function watchRuntime(): Runtime {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let lastUtilization = performance.eventLoopUtilization();

  // `reset` starts a new window for the delay figures; only the metric reader asks for it, so a
  // person reading /debug/vars does not blank the next export
  const stats = (reset = false): RuntimeStats => {
    const memory = process.memoryUsage();
    const utilization = performance.eventLoopUtilization(lastUtilization);
    lastUtilization = performance.eventLoopUtilization();
    const read = {
      uptimeSeconds: Math.round(process.uptime()),
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      loopDelayMs: {
        p50: delay.percentile(50) / NS_PER_MS,
        p99: delay.percentile(99) / NS_PER_MS,
        max: delay.max / NS_PER_MS,
      },
      loopUtilization: utilization.utilization,
    };
    if (reset) {
      delay.reset();
    }
    return read;
  };

  // names follow the OpenTelemetry Node.js runtime conventions; delays are in seconds
  const instruments = {
    p50: meter().createObservableGauge('nodejs.eventloop.delay.p50', { unit: 's' }),
    p99: meter().createObservableGauge('nodejs.eventloop.delay.p99', { unit: 's' }),
    max: meter().createObservableGauge('nodejs.eventloop.delay.max', { unit: 's' }),
    utilization: meter().createObservableGauge('nodejs.eventloop.utilization', { unit: '1' }),
    rss: meter().createObservableGauge('process.memory.usage', { unit: 'By' }),
    heap: meter().createObservableGauge('v8js.memory.heap.used', { unit: 'By' }),
  };
  const observed = Object.values(instruments);
  const observe: Parameters<ReturnType<typeof meter>['addBatchObservableCallback']>[0] = (
    result,
  ) => {
    const now = stats(true);
    result.observe(instruments.p50, now.loopDelayMs.p50 / 1000);
    result.observe(instruments.p99, now.loopDelayMs.p99 / 1000);
    result.observe(instruments.max, now.loopDelayMs.max / 1000);
    result.observe(instruments.utilization, now.loopUtilization);
    result.observe(instruments.rss, now.rssBytes);
    result.observe(instruments.heap, now.heapUsedBytes);
  };
  meter().addBatchObservableCallback(observe, observed);

  return {
    stats,
    stop() {
      meter().removeBatchObservableCallback(observe, observed);
      delay.disable();
    },
  };
}
