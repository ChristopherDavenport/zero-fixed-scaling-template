// Tiny migration runner. Lists migrations/{driver}/*.sql alphabetically,
// applies any not yet recorded in the _migrations table. Idempotent.

import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { createDb } from './db.js'

const main = async () => {
  const config = await loadConfig()
  const db = createDb(config.database)
  const migrationsDir = fileURLToPath(
    new URL(`../migrations/${db.driver === 'libsql' ? 'sqlite' : 'postgres'}/`, import.meta.url),
  )

  await db.kysely.schema
    .createTable('_migrations')
    .ifNotExists()
    .addColumn('name', 'text', (c) => c.primaryKey())
    .addColumn('applied_at', 'bigint', (c) => c.notNull())
    .execute()

  const appliedRows = await db.kysely.selectFrom('_migrations').select('name').execute()
  const applied = new Set(appliedRows.map((r) => r.name))

  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()

  for (const file of files) {
    if (applied.has(file)) continue
    console.log(`[migrate] applying ${file} (${db.driver})`)
    const sql = await readFile(`${migrationsDir}${file}`, 'utf8')
    await db.executeScript(sql)
    await db.kysely
      .insertInto('_migrations')
      .values({ name: file, applied_at: Date.now() })
      .execute()
  }

  console.log('[migrate] done')
  await db.close()
}

main().catch((err) => {
  console.error('[migrate] failed', err)
  process.exit(1)
})
