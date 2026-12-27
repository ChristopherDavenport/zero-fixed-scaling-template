import { createClient, type Client } from '@libsql/client'
import { Kysely, PostgresDialect } from 'kysely'
import { LibsqlDialect } from '@libsql/kysely-libsql'
import pg from 'pg'
import type { DatabaseConfig, DatabaseDriver } from './config.js'
import type { DbTimestamp } from './lib/timestamps.js'

export type { DbTimestamp } from './lib/timestamps.js'
export { toDate, toDbTimestamp } from './lib/timestamps.js'

// The storage schema is OURS, not the contract's. contract/openapi.yaml
// describes the wire; how a Note is stored — one table or three, which columns
// are indexed, what is denormalized — is an implementation decision that
// changes on its own schedule without touching the contract. Keep it that way:
// nothing in this file should be derivable from the contract, and nothing in
// the contract should be derivable from this file.
//
// Migrations in migrations/{sqlite,postgres}/ are the source of truth for these
// shapes; they are hand-written in both dialects with identical filenames.

export type NotesRow = {
  id: string
  user_id: string
  title: string
  body: string
  created_at: DbTimestamp
  updated_at: DbTimestamp
}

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
