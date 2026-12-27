import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'

// Web build output. Path is the same in every environment because we always
// keep apps/api and apps/web siblings:
//   dev (tsx): apps/api/src/static.ts → ../../web/dist
//   built:    apps/api/dist/index.js → ../../web/dist
//   container: /app/api/dist/index.js → /app/web/dist
const webDistUrl = new URL('../../web/dist/', import.meta.url)

export const mountStatic = (app: Hono): void => {
  const root = fileURLToPath(webDistUrl)

  if (!existsSync(root)) {
    console.warn(`[static] ${root} not found; static assets disabled`)
    app.get('/', (c) => c.text('API only — web assets not built. Run `pnpm --filter web build`.'))
    return
  }

  console.log('[static] serving web assets from', root)
  app.use('/*', serveStatic({ root }))

  // The API reference. Registered before the SPA fallback, which would
  // otherwise answer /docs with index.html. openish uses hash routing, so
  // /docs#/tags/notes/listNotes needs no rewrite beyond this one path.
  app.get('/docs', serveStatic({ path: 'docs.html', root }))
  // SPA fallback: any unmatched non-API GET returns index.html so the Lit
  // router can take over.
  app.get('*', serveStatic({ path: 'index.html', root }))
}
