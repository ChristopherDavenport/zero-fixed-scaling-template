import { getSecret, requireSecret } from './secrets.js'

export type DatabaseDriver = 'libsql' | 'postgres'

export type DatabaseConfig =
  | { readonly driver: 'libsql'; readonly url: string; readonly authToken: string | null }
  | { readonly driver: 'postgres'; readonly url: string }

export type Config = {
  readonly env: 'development' | 'production'
  readonly port: number
  readonly database: DatabaseConfig
  readonly auth: { readonly secret: string; readonly baseUrl: string; readonly trustedOrigins: string[] }
  readonly honeycomb: {
    readonly enabled: boolean
    readonly apiKey: string | null
    readonly dataset: string
    readonly sampleRate: number
  }
}

// Maps the URL scheme to a driver. Throws on unknown schemes so a typo in
// DATABASE_URL fails loudly at startup instead of silently picking a default.
export const detectDriver = (url: string): DatabaseDriver => {
  const scheme = url.split(':', 1)[0]?.toLowerCase() ?? ''
  if (scheme === 'file' || scheme === 'libsql' || scheme === 'ws' || scheme === 'wss') {
    return 'libsql'
  }
  if (scheme === 'postgres' || scheme === 'postgresql') return 'postgres'
  throw new Error(
    `unsupported DATABASE_URL scheme: ${scheme || '(empty)'} — expected file:, libsql://, postgres://`,
  )
}

export const loadConfig = async (): Promise<Config> => {
  const env = process.env['NODE_ENV'] === 'production' ? 'production' : 'development'
  const port = Number(process.env['PORT'] ?? 8080)

  const databaseUrl = await requireSecret('DATABASE_URL')
  const driver = detectDriver(databaseUrl)
  const database: DatabaseConfig =
    driver === 'libsql'
      ? { driver, url: databaseUrl, authToken: await getSecret('DATABASE_AUTH_TOKEN') }
      : { driver, url: databaseUrl }

  const authSecret = await requireSecret('BETTER_AUTH_SECRET')
  const authBaseUrl = process.env['BETTER_AUTH_BASE_URL'] ?? `http://localhost:${port}`

  const honeycombEnabled = process.env['HONEYCOMB_ENABLED'] === 'true'
  const honeycombApiKey = honeycombEnabled ? await getSecret('HONEYCOMB_API_KEY') : null
  const honeycombDataset = process.env['HONEYCOMB_DATASET'] ?? 'scaling-setup-api'
  const honeycombSampleRate = Number(process.env['HONEYCOMB_SAMPLE_RATE'] ?? 1)

  return Object.freeze({
    env,
    port,
    database,
    auth: {
      secret: authSecret,
      baseUrl: authBaseUrl,
      trustedOrigins: env === 'development'
        ? [authBaseUrl, `http://localhost:5173`, `http://127.0.0.1:5173`]
        : [authBaseUrl],
    },
    honeycomb: {
      enabled: honeycombEnabled,
      apiKey: honeycombApiKey,
      dataset: honeycombDataset,
      sampleRate: honeycombSampleRate,
    },
  })
}
