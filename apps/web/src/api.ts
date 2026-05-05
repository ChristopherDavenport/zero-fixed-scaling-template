import type { Health, Note, NewNoteInput } from '@scaling-setup/shared'

const json = async <T>(res: Response): Promise<T> => {
  if (!res.ok) {
    const body = await res.text().catch(() => res.statusText)
    throw new Error(`${res.status}: ${body}`)
  }
  return res.json() as Promise<T>
}

export const api = {
  health: async () => json<Health>(await fetch('/api/health')),

  signUp: async (email: string, password: string, name: string) =>
    json<{ user: { id: string; email: string; name: string } }>(
      await fetch('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, name }),
      }),
    ),

  signIn: async (email: string, password: string) =>
    json<{ user: { id: string; email: string; name: string } }>(
      await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }),
    ),

  signOut: async () => (await fetch('/api/auth/sign-out', { method: 'POST' })).ok,

  session: async (): Promise<{ user: { id: string; email: string; name: string } } | null> => {
    const r = await fetch('/api/auth/get-session')
    return r.ok ? r.json() : null
  },

  listNotes: async () => json<Note[]>(await fetch('/api/notes')),

  createNote: async (input: NewNoteInput) =>
    json<Note>(
      await fetch('/api/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    ),

  deleteNote: async (id: string) =>
    (await fetch(`/api/notes/${id}`, { method: 'DELETE' })).ok,
}
