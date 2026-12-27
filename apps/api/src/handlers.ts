// The implementation of the contract, and the only place the wire layer and
// the storage layer meet.
//
// `Handlers` is generated from contract/openapi.yaml, so the signatures here
// are fixed: a handler returns the declared success type, or `fail(...)` with
// one of the error codes the contract declares for that operation. The 401 is
// handled upstream and never reaches this file.
//
// Everything below the signature is ours. The queries, the row shapes, the
// ownership scoping, the ranking — none of it is described by the contract and
// none of it should be. Rewriting `listNotes` to read from a cache, a join
// across three tables, or another service is a change to this file alone.

import { randomUUID } from 'node:crypto'
import type { Note } from '@scaling-setup/shared/generated/contract.js'
import { fail, type Handlers } from './generated/routes.js'
import { toDate, toDbTimestamp, type Db, type NotesRow } from './db.js'

const NOTE_COLUMNS = ['id', 'user_id', 'title', 'body', 'created_at', 'updated_at'] as const

// Storage row -> the contract's domain shape. This mapping is the seam: it is
// the one thing that has to change when either side moves, and it is explicit
// so that the change is visible in review.
const rowToNote = (row: NotesRow): Note => ({
  id: row.id,
  userId: row.user_id,
  title: row.title,
  body: row.body,
  createdAt: toDate(row.created_at),
  updatedAt: toDate(row.updated_at),
})

// Term frequency over title and body, squashed into the [0,1] the contract
// declares for NoteMatch.score.
const relevance = (note: Note, terms: readonly string[]): number => {
  const haystack = `${note.title} ${note.body}`.toLowerCase()
  const hits = terms.filter((t) => haystack.includes(t)).length
  if (hits === 0) return 0
  const titleBoost = terms.some((t) => note.title.toLowerCase().includes(t)) ? 0.25 : 0
  return Math.min(1, hits / terms.length - 0.25 + titleBoost + 0.25)
}

const ownedBy = (db: Db, userId: string) =>
  db.kysely.selectFrom('notes').select([...NOTE_COLUMNS]).where('user_id', '=', userId)

export const buildHandlers = (db: Db): Handlers => ({
  getHealth: async () => ({ status: 'ok', uptime: process.uptime() }),

  listNotes: async ({ user }) => {
    const rows = await ownedBy(db, user.id).orderBy('created_at', 'desc').execute()
    return rows.map(rowToNote)
  },

  createNote: async ({ user, body }) => {
    const now = toDbTimestamp(db.driver, Date.now())
    const row: NotesRow = {
      id: randomUUID(),
      user_id: user.id,
      title: body.title,
      body: body.body,
      created_at: now,
      updated_at: now,
    }
    await db.kysely.insertInto('notes').values(row).execute()
    return rowToNote(row)
  },

  searchNotes: async ({ user, query }) => {
    const terms = query.q.toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return fail(400, 'invalid_input', 'q must contain at least one term')

    const rows = await ownedBy(db, user.id).execute()
    return rows
      .map(rowToNote)
      .map((note) => ({ note, score: relevance(note, terms) }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, query.limit ?? 10)
  },

  deleteNote: async ({ user, params }) => {
    const result = await db.kysely
      .deleteFrom('notes')
      .where('id', '=', params.id)
      .where('user_id', '=', user.id)
      .executeTakeFirst()
    if (Number(result.numDeletedRows) === 0)
      return fail(404, 'not_found', 'note not found')
  },
})
