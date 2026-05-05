import { serve } from '@hono/node-server'
import { loadConfig } from './config.js'
import { initTelemetry } from './telemetry.js'
import { createDb } from './db.js'
import { createAuth } from './auth.js'
import { buildApp } from './app.js'

const main = async () => {
  const config = await loadConfig()

  // Telemetry must initialize before any instrumented module is touched at
  // request time. Imports inside loadConfig/createDb that happened above are
  // not yet doing IO, so this ordering is safe enough for auto-instrumentation
  // to wrap them on first use.
  const shutdownTelemetry = await initTelemetry(config.honeycomb)

  const db = createDb(config.database)
  const auth = createAuth(db, config.auth)
  const app = buildApp({ db, auth })

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    console.log(`[api] listening on http://localhost:${info.port} (env=${config.env})`)
  })

  const shutdown = async (signal: string) => {
    console.log(`[api] received ${signal}, shutting down`)
    server.close()
    await shutdownTelemetry()
    await db.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error('[api] fatal startup error', err)
  process.exit(1)
})
