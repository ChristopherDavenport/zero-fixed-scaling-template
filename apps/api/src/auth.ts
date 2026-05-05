import { betterAuth } from 'better-auth'
import type { Db } from './db.js'
import type { Config } from './config.js'

export type Auth = ReturnType<typeof createAuth>

export const createAuth = (db: Db, cfg: Config['auth']) =>
  betterAuth({
    database: {
      db: db.kysely,
      type: db.driver === 'postgres' ? 'postgres' : 'sqlite',
    },
    secret: cfg.secret,
    baseURL: cfg.baseUrl,
    emailAndPassword: {
      enabled: true,
    },
    trustedOrigins: cfg.trustedOrigins,
  })
