import { createRequire } from 'node:module'
import type { Config } from './config.js'

export type TelemetryShutdown = () => Promise<void>

const noopShutdown: TelemetryShutdown = async () => {}

// Initializes OpenTelemetry → Honeycomb when the flag is on. All OTel imports
// are dynamic so the deps stay out of the cold-start path when disabled.
export const initTelemetry = async (cfg: Config['honeycomb']): Promise<TelemetryShutdown> => {
  if (!cfg.enabled) return noopShutdown
  if (!cfg.apiKey) {
    console.warn('[telemetry] HONEYCOMB_ENABLED=true but HONEYCOMB_API_KEY is missing; skipping')
    return noopShutdown
  }

  const [
    { NodeSDK },
    { OTLPTraceExporter },
    { TraceIdRatioBasedSampler },
    { resourceFromAttributes },
    { getNodeAutoInstrumentations },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-proto'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/auto-instrumentations-node'),
  ])

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': 'scaling-setup-api',
      // Honeycomb uses this to weight sampled events back to true counts.
      SampleRate: cfg.sampleRate,
    }),
    sampler: new TraceIdRatioBasedSampler(1 / Math.max(1, cfg.sampleRate)),
    traceExporter: new OTLPTraceExporter({
      url: 'https://api.honeycomb.io/v1/traces',
      headers: {
        'x-honeycomb-team': cfg.apiKey,
        'x-honeycomb-dataset': cfg.dataset,
      },
    }),
    instrumentations: [getNodeAutoInstrumentations()],
    // Traces only. Left unset, the SDK exports metrics and logs to localhost:4318.
    metricReaders: [],
    logRecordProcessors: [],
  })

  sdk.start()
  // The server module imported node:http before the SDK started. Instrumentation
  // patches http when it is next required, so without this no request is traced.
  createRequire(import.meta.url)('node:http')
  console.log('[telemetry] honeycomb tracing enabled, sampleRate=1/' + cfg.sampleRate)

  return async () => {
    await sdk.shutdown()
  }
}
