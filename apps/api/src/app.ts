import { Hono } from 'hono'
import { logger } from 'hono/logger'
import type { Db } from './db.js'
import type { Auth } from './auth.js'
import { healthRoutes } from './routes/health.js'
import { buildNotesRoutes } from './routes/notes.js'
import { mountStatic } from './static.js'

export type AppDeps = {
  readonly db: Db
  readonly auth: Auth
}

export const buildApp = ({ db, auth }: AppDeps): Hono => {
  const app = new Hono()

  app.use('*', logger())

  // better-auth handles its own routes under /api/auth/*
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  app.route('/api/health', healthRoutes)
  app.route('/api/notes', buildNotesRoutes(db, auth))

  app.onError((err, c) => {
    console.error('[api] unhandled error', err)
    return c.json({ error: 'internal_error', message: err.message }, 500)
  })

  // Static assets and SPA fallback last so /api/* wins.
  mountStatic(app)

  return app
}
