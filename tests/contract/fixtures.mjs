// Hand-written. `pnpm gen` creates this once and never overwrites it — the
// happy path is judgment, not projection.
//
// One entry per operationId. Return the request to send, or null to skip.
// `ctx.created[operationId]` holds the parsed 2xx body of any earlier
// operation in contract order, so a delete can reuse a created id.

export const fixtures = {
  // GET /health
  getHealth: () => ({}),

  // GET /notes
  listNotes: () => ({}),

  // POST /notes
  createNote: () => ({
    body: { title: 'contract fixture', body: 'written by the conformance suite' },
  }),

  // GET /notes/search — runs after createNote, so there is something to match
  searchNotes: () => ({ query: { q: 'contract fixture' } }),

  // DELETE /notes/{id} — reuses the note createNote just made
  deleteNote: (ctx) =>
    ctx.created.createNote ? { path: { id: ctx.created.createNote.id } } : null,
}
