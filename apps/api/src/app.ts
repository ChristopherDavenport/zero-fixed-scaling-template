import { Hono } from 'hono'
import { logger } from 'hono/logger'
import type { Db } from './db.js'
import type { Auth } from './auth.js'
import { buildContractRoutes } from './generated/routes.js'
import { buildHandlers } from './handlers.js'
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

  // Every operation in contract/openapi.yaml, mounted at the contract's server
  // prefix. Registered after better-auth so /api/auth/* still wins.
  //
  // The generated layer gets no database. It knows how to resolve a caller and
  // which handler to call; the handlers own everything else.
  app.route(
    '/api',
    buildContractRoutes({
      resolveSession: async (req) => {
        const session = await auth.api.getSession({ headers: req.headers })
        return session?.user ? { id: session.user.id } : null
      },
      handlers: buildHandlers(db),
    }),
  )

  app.onError((err, c) => {
    console.error('[api] unhandled error', err)
    return c.json({ error: 'internal_error', message: err.message }, 500)
  })

  // Static assets and SPA fallback last so /api/* wins.
  mountStatic(app)

  return app
}
