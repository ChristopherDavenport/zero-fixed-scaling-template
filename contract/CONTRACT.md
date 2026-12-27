# The contract format

`contract/openapi.yaml` is the law **for the wire**. It describes paths, auth,
request shapes and response shapes. Everything under a `generated/` directory is
a mechanical projection of it, overwritten on every `pnpm gen`, and CI fails if
any of it was hand-edited or left stale.

It describes nothing about storage, and it must stay that way.

## The boundary

This is the rule the rest of the document exists to protect:

> The contract governs what crosses the network. How any of it is produced —
> which tables, which columns, which indexes, one query or five, a database or a
> cache or another service — is the implementation's business and changes
> without a contract revision.

Coupling the two is tempting because a CRUD service makes them look congruent,
and it is wrong for concrete reasons:

- **Version churn.** If a table name lives in the contract, adding an index or
  denormalizing a column forces an `info.version` bump for a change no client
  can observe. Once versions move for invisible reasons they stop meaning
  anything.
- **The congruence is a coincidence.** The moment a resource is assembled from a
  join, computed on read, cached, or soft-deleted, any `table:` annotation in
  the contract is simply false.
- **Portability.** A contract that names your tables stops describing *an* API
  and starts describing *your implementation* of one. Nobody else can implement
  it, and you cannot mock it.

So there is no `x-persist`, no `x-column`, no table, and no query anywhere in
`contract/openapi.yaml` or in anything generated from it. Storage lives in
`apps/api/src/db.ts` and `apps/api/migrations/`, hand-written, owned by the
implementation.

## The pipeline

```
contract/openapi.yaml                          the wire — the law
        │
        │  pnpm gen  (deterministic; no model involved)
        ▼
packages/shared/src/generated/contract.ts      domain + wire types, mappers
apps/api/src/generated/validate.ts             plain-TS request validation
apps/api/src/generated/routes.ts               routing, auth gate, typed handler holes
apps/web/src/generated/client.ts               typed client, wire → domain
tests/contract/{schemas,operations}.json       the conformance runner's inputs
tests/contract/contract.test.mjs               the black-box conformance suite
        │
        ▼
apps/api/src/handlers.ts    ← implements Handlers. THE ONLY PLACE THE TWO MEET.
        ▲
        │
apps/api/src/db.ts + apps/api/migrations/      storage — hand-written, ours
```

`apps/api/src/generated/routes.ts` receives a `Handlers` object and a
`resolveSession` function. It is given no database and has no way to reach one.

## The reference page

`/docs` renders the contract with [openish](https://github.com/ChristopherDavenport/openish)
— Lit web components, which is what this template's frontend already is, so the
docs page costs no second framework.

Three pieces:

- **`apps/web/public/openapi.json`** — the contract as a served document,
  generated. This is what the page reads and what any consumer generates a
  client from.
- **`apps/web/docs.html`** — the page shell, generated so its `<title>` and
  description track `info` rather than drifting from it. A second Vite entry,
  not a route in the SPA: the application bundle never pays for the renderer,
  the page needs no router, and a reference that still works when the app
  bundle is broken is worth having.
- **`apps/web/public/openish.js`** — the renderer's standalone bundle, vendored
  by `pnpm docs:vendor` and gitignored. Vendored rather than loaded from a CDN
  because an external host is one more thing that can be down, and one more
  origin to allow through any CSP this service grows. Cloud Run serving one more
  static file costs nothing.

openish uses hash routing here, which is its default: `/docs#/tags/notes` asks
the server only for `/docs`, so deep links work with no rewrite rule beyond the
single `/docs` route in `apps/api/src/static.ts`.

**openish is not published to npm yet.** Until it is, point the vendor script at
a local build:

```sh
OPENISH_DIST=~/coding/openish/packages/elements/dist/standalone.js pnpm docs:vendor
```

Without it the build still succeeds — `pnpm docs:vendor` writes a placeholder
that renders a short explanation and a link to `/openapi.json`, rather than an
empty page. Once `@openish/elements` is on npm, `pnpm add -D @openish/elements`
and the script finds it by itself.

### The document is under test

Conformance asserts that the operations declared by the served
`/openapi.json` are exactly the operations the suite exercises. If a published
reference could drift from the service, it would be decoration. Because
`/openapi.json` comes from the web build, `pnpm test:contract` needs
`pnpm build` to have run.

## What is mechanical, and what is not

Generated, because it is a pure function of the contract:

- wire types, domain types, and the mappers between them
- request body and query-string validation, with coercion and defaults
- routing, including static-before-templated ordering
- the session gate and the 401
- domain → wire mapping, status codes, and the error envelope
- the typed browser client
- the served `openapi.json` and the `/docs` page shell
- the conformance suite

Hand-written, because it is judgment:

- `apps/api/src/handlers.ts` — how each operation is actually satisfied
- `apps/api/src/db.ts` and `apps/api/migrations/` — the storage schema
- `tests/contract/fixtures.mjs` — happy-path requests (`pnpm gen` writes this
  once and never overwrites it)

## Two type layers, always

`Note` is what code holds once parsed: `createdAt` is a `Date`. `WireNote` is
what crosses the network: `createdAt` is an ISO string. `noteToWire` /
`noteFromWire` convert.

This is not pedantry. Before the contract, `packages/shared` declared
`Note.createdAt: Date` and `apps/web` obtained it from `res.json()`, where it is
a string. The type was a lie that would have thrown on the first `.getTime()`.

Note that neither layer is a storage shape. `NotesRow` in `db.ts` is a third,
unrelated thing, and `handlers.ts` maps between them explicitly — that mapping
function is the seam, and keeping it visible is the point.

## Standard OpenAPI, and two extensions

Auth is declared with standard `security` / `securitySchemes`. The root
`security` block makes the API **secure by default**; an operation opts out with
`security: []`. Server-supplied properties use standard `readOnly: true`.

Only two vendor extensions exist:

### `x-contract` (root, required)

```yaml
x-contract:
  finalized: true          # codegen refuses to run while this is false
  service: { name: notes, slug: notes }
```

`finalized: false` is the drafting state — lint still runs, generation does not.
Flipping it to `true` is the act that makes the document law.

### `x-derived-from` (schema level)

```yaml
NewNoteInput:
  x-derived-from: Note
```

An API-level consistency lint: asserts this input is a strict subset of the
resource's client-writable properties. Lint fails if it names a property the
resource does not have, or one the resource marks `readOnly`. This is what stops
an input schema from quietly growing the ability to set `userId`.

## The handler surface

Every operation gets a typed hole. Its argument type and return type both come
from the contract:

```ts
readonly searchNotes: (ctx: SearchNotesCtx) => Promise<ReadonlyArray<NoteMatch> | Fail<400>>
readonly deleteNote:  (ctx: DeleteNoteCtx)  => Promise<void | Fail<404>>
```

A handler returns the declared success type, or `fail(...)` with one of the
error statuses the contract declares for that operation — `Fail<404>` is
constructible for `deleteNote` only because the contract declares a 404. The
401 is the wire layer's job and never reaches a handler; on a secured operation
`ctx.user` is non-null by construction.

`ctx` carries `user`, and `body` / `query` / `params` where the operation
declares them, already validated and coerced. It also carries `req` for anything
the contract does not model.

## Lint rules

`pnpm contract:lint`. Every rule exists because its absence produces a document
that looks like a contract and does not function as one.

- every operation has an `operationId`, and they are unique
- every operation declares at least one success response
- an operation requiring a session declares a `401`
- security schemes referenced by an operation are declared in
  `components.securitySchemes`
- every response has a description, and (except `204`) a JSON schema
- responses and request bodies `$ref` a **named** schema — no anonymous inline
  objects, because they cannot be validated by name or shared with a client
- every `>= 400` response uses `ApiError`
- object schemas set `additionalProperties: false`
- `x-derived-from` inputs never expose a `readOnly` property

None of these are about storage, and none should be added.

## The four gates

Law without enforcement is documentation. CI runs all four:

| gate | command | catches |
| --- | --- | --- |
| 1. lint | `pnpm contract:lint` | a malformed or unfinalized contract |
| 2. no-drift | `pnpm contract:check` | a hand-edited generated file, or a contract change nobody regenerated |
| 3. types | `pnpm typecheck` | a handler that no longer satisfies its generated signature |
| 4. conformance | `pnpm test:contract` | a **running service** that does not obey the contract, or a published `/openapi.json` that is not it |

Gate 2 is what makes the output *finalized* rather than merely produced:
`contract/.contract-lock.json` records the contract's sha256 and the sha256 of
every emitted file, and `--check` regenerates in memory and diffs.

Gate 4 is black-box over HTTP against `CONTRACT_BASE_URL`, so the same suite
validates `pnpm dev`, the container, and a deployed Cloud Run revision:

```sh
CONTRACT_BASE_URL=https://my-service-xyz.run.app pnpm test:contract
```

It asserts three things per operation: the status returned is one the contract
declares (a `500` or an undeclared `4xx` fails), the response body validates
against the declared schema for that status, and secured operations answer an
anonymous caller with exactly `401`. Operations without a fixture are reported
by name as unverified rather than silently skipped.

Because the suite is black-box, it is also the check that the boundary is real:
a storage change that does not change the wire must leave all 18 assertions
passing and every generated file byte-identical.

## Why validation is emitted, not compiled

`apps/api/src/generated/validate.ts` is plain TypeScript, not Ajv. The service
runs on Cloud Run at `min-instances=0`, so anything in the request path is paid
for on every cold start — the same reasoning that keeps OpenTelemetry behind a
dynamic import in `telemetry.ts`. The constraints a contract can express are
simple enough to emit directly, the emitted checks are readable in review, and
the API keeps zero runtime validation dependencies.

The conformance runner still uses real JSON Schema validation via Ajv, because
it runs in CI where fidelity is what matters and the cost is nothing. Ajv is a
root `devDependency` and never enters the deployed image.

## Changing the contract

1. Edit `contract/openapi.yaml`.
2. `pnpm gen`.
3. Fill in any new hole in `Handlers` — `pnpm typecheck` tells you which.
4. Add a fixture for the new operation.
5. `pnpm contract:check && pnpm typecheck && pnpm test:contract`.
6. Commit the contract, the generated output, and the lock together.

Bump `info.version` on any change a client can observe. Adding a required
request field, removing a response field, removing an operation, or narrowing an
enum are breaking; adding an optional field or a new operation is not. **A
storage change is never a reason to touch `info.version`.**

## Changing storage

1. Write the migration in **both** `migrations/sqlite/` and
   `migrations/postgres/` with identical filenames.
2. Update the row type in `apps/api/src/db.ts`.
3. Update the mapping in `apps/api/src/handlers.ts`.
4. `pnpm typecheck && pnpm test:contract`.

Do not touch `contract/openapi.yaml`, and do not run `pnpm gen`. If a storage
change forces a contract change, the wire genuinely changed and that is a
separate, versioned decision.

## Known gaps

- **Path-parameter formats are not enforced.** A `format: uuid` path param that
  receives `not-a-uuid` simply matches nothing, so `DELETE /notes/not-a-uuid`
  answers `404`, not `400`. That is self-consistent — the operation declares
  `404` and not `400`, so a `400` would itself be a conformance violation — but
  if you want malformed ids rejected up front, the generator needs to emit path
  validation and the operation needs to declare a `400`.
- **Breaking-change detection.** `info.version` is recorded in the lock but
  nothing compares two revisions yet. `oasdiff` against the previous tag is the
  intended gate.
- **`apps/web/src/api.ts`** still hand-rolls the notes calls that
  `apps/web/src/generated/client.ts` now covers. Its auth helpers have no
  contract equivalent, because better-auth owns `/api/auth/*` and is not
  described by this document.
