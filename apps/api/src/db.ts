import { createClient, type Client } from '@libsql/client'
import { Kysely, PostgresDialect } from 'kysely'
import { LibsqlDialect } from '@libsql/kysely-libsql'
import pg from 'pg'
import type { DatabaseConfig, DatabaseDriver } from './config.js'

// Timestamp columns store as INTEGER ms epochs on libsql and TIMESTAMPTZ on
// postgres, so the runtime row shape diverges per driver. Read paths must
// normalize via `toDate` in db helpers; writes must use `toDbTimestamp`.
export type DbTimestamp = number | Date

export type NotesRow = {
  id: string
  user_id: string
  title: string
  body: string
  created_at: DbTimestamp
  updated_at: DbTimestamp
}

export const toDate = (v: DbTimestamp): Date => (v instanceof Date ? v : new Date(Number(v)))

export const toDbTimestamp = (driver: DatabaseDriver, ms: number): DbTimestamp =>
  driver === 'postgres' ? new Date(ms) : ms

export type MigrationsRow = {
  name: string
  applied_at: number
}

// Only tables queried from app code need to appear here. better-auth manages
// its own tables internally and accesses them via its own typed wrapper.
export type Database = {
  notes: NotesRow
  _migrations: MigrationsRow
}

export type Db = {
  readonly driver: DatabaseDriver
  readonly kysely: Kysely<Database>
  readonly executeScript: (sql: string) => Promise<void>
  readonly close: () => Promise<void>
}

const createLibsqlDb = (cfg: Extract<DatabaseConfig, { driver: 'libsql' }>): Db => {
  const clientOpts = {
    url: cfg.url,
    ...(cfg.authToken ? { authToken: cfg.authToken } : {}),
  }
  const client: Client = createClient(clientOpts)
  const kysely = new Kysely<Database>({ dialect: new LibsqlDialect(clientOpts) })
  return {
    driver: 'libsql',
    kysely,
    executeScript: async (sql) => {
      await client.executeMultiple(sql)
    },
    close: async () => {
      await kysely.destroy()
      client.close()
    },
  }
}

const createPostgresDb = (cfg: Extract<DatabaseConfig, { driver: 'postgres' }>): Db => {
  const pool = new pg.Pool({ connectionString: cfg.url })
  const kysely = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
  return {
    driver: 'postgres',
    kysely,
    executeScript: async (sql) => {
      await pool.query(sql)
    },
    close: async () => {
      await kysely.destroy()
    },
  }
}

export const createDb = (cfg: DatabaseConfig): Db =>
  cfg.driver === 'libsql' ? createLibsqlDb(cfg) : createPostgresDb(cfg)
