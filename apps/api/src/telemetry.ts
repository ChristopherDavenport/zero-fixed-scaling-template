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
    { Resource },
    { getNodeAutoInstrumentations },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-proto'),
    import('@opentelemetry/sdk-trace-node'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/auto-instrumentations-node'),
  ])

  const sdk = new NodeSDK({
    resource: new Resource({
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
  })

  sdk.start()
  console.log('[telemetry] honeycomb tracing enabled, sampleRate=1/' + cfg.sampleRate)

  return async () => {
    await sdk.shutdown()
  }
}
