// OpenTelemetry: traces, metrics and logs over OTLP/HTTP, off unless OTEL_ENABLED is on.
//
// Code records through `@opentelemetry/api` whether or not this is on: with nothing registered
// every span, counter and gauge is a no-op, so call sites never check a flag. The SDK packages are
// loaded only when telemetry is on.
//
// There is no auto-instrumentation: the server ships as one bundled file, and instrumentation that
// patches modules as they load cannot see inside a bundle. HTTP spans come from middleware
// (http.ts); a game adds its own spans with `withSpan` and its own instruments with `meter`.
import {
  metrics,
  SpanStatusCode,
  trace,
  type Attributes,
  type Meter,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import { logs, type Logger as OtelLogger } from '@opentelemetry/api-logs';
import type { KitConfig } from './env.ts';

export interface Telemetry {
  enabled: boolean;
  /** Flush what is buffered and stop exporting. */
  shutdown(): Promise<void>;
}

const SCOPE = 'madtsuki';

export function tracer(): Tracer {
  return trace.getTracer(SCOPE);
}

export function meter(): Meter {
  return metrics.getMeter(SCOPE);
}

let logSink: OtelLogger | null = null;

/** pino level to OTLP severity. */
function severity(level: number): { severityNumber: number; severityText: string } {
  if (level >= 60) return { severityNumber: 21, severityText: 'FATAL' };
  if (level >= 50) return { severityNumber: 17, severityText: 'ERROR' };
  if (level >= 40) return { severityNumber: 13, severityText: 'WARN' };
  if (level >= 30) return { severityNumber: 9, severityText: 'INFO' };
  if (level >= 20) return { severityNumber: 5, severityText: 'DEBUG' };
  return { severityNumber: 1, severityText: 'TRACE' };
}

/**
 * One finished log line (the JSON the logger wrote, after its redaction) as an OTLP log record.
 * Does nothing while telemetry is off.
 */
export function exportLogLine(line: string): void {
  if (logSink === null) {
    return;
  }
  let row: unknown;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (typeof row !== 'object' || row === null) {
    return;
  }
  const {
    msg,
    level,
    time: _time,
    pid: _pid,
    hostname: _hostname,
    ...rest
  } = row as Record<string, unknown>;
  const attributes: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      attributes[key] = value;
    }
  }
  logSink.emit({
    ...severity(typeof level === 'number' ? level : 30),
    body: typeof msg === 'string' ? msg : '',
    attributes,
  });
}

export async function startTelemetry(config: KitConfig): Promise<Telemetry> {
  const { telemetry } = config;
  if (!telemetry.enabled) {
    return { enabled: false, shutdown: () => Promise.resolve() };
  }
  const [traceSdk, metricSdk, logSdk, traceExporter, metricExporter, logExporter, resources] =
    await Promise.all([
      import('@opentelemetry/sdk-trace-node'),
      import('@opentelemetry/sdk-metrics'),
      import('@opentelemetry/sdk-logs'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/exporter-metrics-otlp-http'),
      import('@opentelemetry/exporter-logs-otlp-http'),
      import('@opentelemetry/resources'),
    ]);
  const resource = resources.resourceFromAttributes({
    'service.name': config.service,
    'service.version': config.version,
    'service.namespace': 'madtsuki',
    'vcs.ref.head.revision': config.commit,
  });
  const exporterOptions = (signal: string): { url: string; headers: Record<string, string> } => ({
    url: `${telemetry.endpoint}/v1/${signal}`,
    headers: telemetry.headers,
  });

  const tracerProvider = new traceSdk.NodeTracerProvider({
    resource,
    // a trace a caller chose not to record stays unrecorded here
    sampler: new traceSdk.ParentBasedSampler({
      root: new traceSdk.TraceIdRatioBasedSampler(telemetry.sampleRate),
    }),
    spanProcessors: [
      new traceSdk.BatchSpanProcessor(
        new traceExporter.OTLPTraceExporter(exporterOptions('traces')),
      ),
    ],
  });
  tracerProvider.register();

  const meterProvider = new metricSdk.MeterProvider({
    resource,
    readers: [
      new metricSdk.PeriodicExportingMetricReader({
        exporter: new metricExporter.OTLPMetricExporter(exporterOptions('metrics')),
        exportIntervalMillis: telemetry.metricIntervalMs,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);

  const loggerProvider = new logSdk.LoggerProvider({
    resource,
    processors: [
      new logSdk.BatchLogRecordProcessor({
        exporter: new logExporter.OTLPLogExporter(exporterOptions('logs')),
      }),
    ],
  });
  logs.setGlobalLoggerProvider(loggerProvider);
  logSink = loggerProvider.getLogger(SCOPE);

  return {
    enabled: true,
    async shutdown() {
      logSink = null;
      // one slow exporter must not hold up the others, or the stop
      await Promise.allSettled([
        tracerProvider.shutdown(),
        meterProvider.shutdown(),
        loggerProvider.shutdown(),
      ]);
    },
  };
}

/** Run `work` inside a span. A thrown error is recorded on the span and thrown again. */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  work: (span: Span) => Promise<T> | T,
): Promise<T> {
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      span.recordException(error instanceof Error ? error : new Error('unknown'));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}
