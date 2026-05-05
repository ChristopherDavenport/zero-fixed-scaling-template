import { Hono } from 'hono'
import type { Health } from '@scaling-setup/shared'

const startedAt = Date.now()

export const healthRoutes = new Hono().get('/', (c) => {
  const body: Health = { status: 'ok', uptime: Date.now() - startedAt }
  return c.json(body)
})
