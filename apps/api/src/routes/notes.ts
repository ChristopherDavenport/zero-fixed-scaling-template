import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import type { Note, NewNoteInput } from '@scaling-setup/shared'
import { toDate, toDbTimestamp, type Db, type NotesRow } from '../db.js'
import type { Auth } from '../auth.js'

const rowToNote = (row: NotesRow): Note => ({
  id: row.id,
  userId: row.user_id,
  title: row.title,
  body: row.body,
  createdAt: toDate(row.created_at),
  updatedAt: toDate(row.updated_at),
})

const listNotes = async (db: Db, userId: string): Promise<Note[]> => {
  const rows = await db.kysely
    .selectFrom('notes')
    .select(['id', 'user_id', 'title', 'body', 'created_at', 'updated_at'])
    .where('user_id', '=', userId)
    .orderBy('created_at', 'desc')
    .execute()
  return rows.map(rowToNote)
}

const createNote = async (db: Db, userId: string, input: NewNoteInput): Promise<Note> => {
  const now = toDbTimestamp(db.driver, Date.now())
  const row: NotesRow = {
    id: randomUUID(),
    user_id: userId,
    title: input.title,
    body: input.body,
    created_at: now,
    updated_at: now,
  }
  await db.kysely.insertInto('notes').values(row).execute()
  return rowToNote(row)
}

const deleteNote = async (db: Db, userId: string, id: string): Promise<boolean> => {
  const result = await db.kysely
    .deleteFrom('notes')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

// Pulls the current user from a better-auth session cookie, or 401s.
const requireUser = async (auth: Auth, req: Request): Promise<{ id: string } | Response> => {
  const session = await auth.api.getSession({ headers: req.headers })
  if (!session?.user) {
    return new Response(
      JSON.stringify({ error: 'unauthenticated', message: 'sign in to access notes' }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )
  }
  return { id: session.user.id }
}

export const buildNotesRoutes = (db: Db, auth: Auth) =>
  new Hono()
    .get('/', async (c) => {
      const user = await requireUser(auth, c.req.raw)
      if (user instanceof Response) return user
      return c.json(await listNotes(db, user.id))
    })
    .post('/', async (c) => {
      const user = await requireUser(auth, c.req.raw)
      if (user instanceof Response) return user
      const body = await c.req.json<NewNoteInput>()
      if (!body?.title || !body?.body) {
        return c.json({ error: 'invalid_input', message: 'title and body required' }, 400)
      }
      const note = await createNote(db, user.id, body)
      return c.json(note, 201)
    })
    .delete('/:id', async (c) => {
      const user = await requireUser(auth, c.req.raw)
      if (user instanceof Response) return user
      const id = c.req.param('id')
      const removed = await deleteNote(db, user.id, id)
      return removed
        ? c.body(null, 204)
        : c.json({ error: 'not_found', message: 'note not found' }, 404)
    })
