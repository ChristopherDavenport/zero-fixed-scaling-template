# AGENTS.md

This file provides guidance to coding agents working in this repository.

## Commands

```sh
pnpm dev               # api on :8080 + vite on :5173 (proxies /api to api)
pnpm build             # builds web then api (web build must exist before api dist runs)
pnpm typecheck         # tsc --noEmit across all workspaces
pnpm migrate           # apply SQL migrations from migrations/{driver}/ to current DATABASE_URL
pnpm start             # run built api (also serves built web assets)
pnpm run deploy        # gcloud run deploy --source . (`run` is required; bare `pnpm deploy` is a pnpm builtin)

pnpm gen               # regenerate every projection of contract/openapi.yaml
pnpm contract:lint     # lint the contract; never writes
pnpm contract:check    # fail if any generated file is stale or hand-edited
pnpm test:gen          # test the contract compiler (tools/gen) itself
pnpm test:contract     # black-box conformance against CONTRACT_BASE_URL (needs pnpm build)
pnpm docs:vendor       # copy the openish standalone bundle into apps/web/public/

pnpm db:pg:up          # start local postgres:16 on :5432, wait for ready
pnpm db:pg:down        # stop (keeps data)
pnpm db:pg:reset       # stop and wipe pgdata volume
```

Filter to a single workspace: `pnpm --filter @scaling-setup/api <script>` (or `web`). There are two test suites: `test:gen`, which needs nothing running, and the contract conformance suite, which needs a running server (`pnpm start` or `pnpm dev`) and talks to it over HTTP.

Node 22.15+ and pnpm 9 are required. The `dev`, `migrate` and `start` scripts in `apps/api` load the root `.env`; variables already set in the environment win over it. `dev` needs the file and reloads when it changes; `migrate` and `start` run without it, as CI does.

## Architecture

### The contract is law — for the wire, and only the wire

`contract/openapi.yaml` is the source of truth for the HTTP surface: paths,
auth, request and response shapes. Everything under a `generated/` directory is
a mechanical projection of it, rewritten by `pnpm gen`.

**It says nothing about storage, and must not.** Tables, columns, indexes and
queries live in `apps/api/src/db.ts` and `apps/api/migrations/`, hand-written.
Putting a table name in the contract makes an index change bump `info.version`
for something no client can observe, and it is a lie the moment a resource is
assembled from a join. `apps/api/src/generated/routes.ts` is given a `Handlers`
object and a `resolveSession` function — it has no database and no way to reach
one.

**Never edit a file whose header says `@generated`.** CI runs `pnpm
contract:check`, which regenerates in memory and fails on any difference, so a
hand-edit cannot survive review. If generated output is wrong, the contract is
wrong — change `contract/openapi.yaml` and re-run `pnpm gen`.

Hand-written on the server side:

- `apps/api/src/handlers.ts` — implements `Handlers`, one hole per operation.
  **This is the only place the wire layer and the storage layer meet.**
  Signatures come from the contract, so a handler cannot answer with an
  undeclared shape or status; everything below the signature is ours.
- `apps/api/src/db.ts` and `apps/api/migrations/` — the storage schema.
- `tests/contract/fixtures.mjs` — happy-path requests for the conformance
  suite. `pnpm gen` creates this once and never overwrites it.

Adding an endpoint means editing the contract, running `pnpm gen`, and filling
whatever hole `pnpm typecheck` reports. It does not mean writing a route file.

Changing storage means writing a migration in both dialects, updating the row
type in `db.ts`, and updating the mapping in `handlers.ts` — **do not touch the
contract and do not run `pnpm gen`.** If a storage change forces a contract
change, the wire genuinely changed and that is a separate, versioned decision.

The format, the extension vocabulary, the lint rules, and the four CI gates are
specified in `contract/CONTRACT.md`. Read that before changing the contract.

Types come in three unrelated layers and conflating them is the bug this design
exists to prevent: `WireNote` is what crosses the network (`createdAt` is an ISO
string), `Note` is what code holds once parsed (`createdAt` is a `Date`), and
`NotesRow` in `db.ts` is a storage shape that resembles neither. The first two
convert with the generated `noteToWire` / `noteFromWire`; the third is mapped
explicitly by `rowToNote` in `handlers.ts`. A handler gets its request body already converted to
the domain type. Never type a `res.json()` result as
a domain type, and never let a row type escape `handlers.ts`.

### The reference page

`/openapi.json` (generated) is the contract as a served document; `/docs`
renders it with [openish](https://github.com/ChristopherDavenport/openish), Lit
web components loaded from the vendored `apps/web/public/openish.js`.

`apps/web/docs.html` is **generated** — its title tracks `info.title` — and is a
second Vite entry (`build.rollupOptions.input` in `apps/web/vite.config.ts`),
not a route in the SPA. `apps/api/src/static.ts` serves `/docs` from
`docs.html`, registered before the SPA fallback which would otherwise answer it
with `index.html`. openish uses hash routing, so nothing else needs a rewrite.

openish is not on npm yet. `pnpm docs:vendor` finds it via `OPENISH_DIST` or
`node_modules`. If neither is present it keeps a bundle vendored earlier, or else
writes an explanatory placeholder — so a build never fails over the docs page,
but an empty one always says why.

### Single Cloud Run service, two apps

`apps/api` (Hono) and `apps/web` (Lit + Vite) deploy as one container. In production, the api process serves built web assets via `apps/api/src/static.ts` with an SPA fallback to `index.html`. The Dockerfile preserves the monorepo layout (`/app/api`, `/app/web`) so that `static.ts`'s relative path `../../web/dist` resolves identically in dev (tsx), built (`apps/api/dist`), and container — **don't flatten this layout**.

`apps/api` builds with esbuild into two self-contained entries, `dist/index.js` and `dist/migrate.js`. npm packages stay external, but `@scaling-setup/shared` is inlined: it ships TypeScript source, which Node refuses to load from `node_modules` in the container. That is why it is a devDependency of the api, and why another workspace package used at runtime needs its own `--alias` in the build script.

In dev, Vite serves the frontend on `:5173` and proxies `/api/*` to the api on `:8080` (see `apps/web/vite.config.ts`).

### Database driver selection

A single `DATABASE_URL` selects the driver via `detectDriver` in `apps/api/src/config.ts`:

- `file:` / `libsql:` / `ws:` / `wss:` → libSQL (local SQLite file or Turso)
- `postgres:` / `postgresql:` → Postgres (local docker or Neon)

`apps/api/src/db.ts` exposes a unified `Db` interface (`{ driver, kysely, executeScript, close }`) and owns the `Database` type. Both drivers share Kysely, so query code works across both, **except for timestamp columns**: libSQL stores ms epochs as `INTEGER`, Postgres uses `TIMESTAMPTZ`. The helpers live in `apps/api/src/lib/timestamps.ts` (re-exported from `db.ts`). Always read with `toDate(row.col)` and write with `toDbTimestamp(db.driver, Date.now())`. Never compare or insert a raw timestamp.

`better-auth` is wired with its own driver flag (`type: 'sqlite' | 'postgres'`) in `auth.ts`. It manages its own tables; the app-level migration runner does not touch them.

Migrations live in two parallel directories: `apps/api/migrations/sqlite/` and `apps/api/migrations/postgres/`. Each driver's directory is applied independently, and the runner (`migrate.ts`) records applied migrations in `_migrations` and is idempotent.

**Adding a migration means writing both a sqlite `.sql` file and a postgres `.sql` file** with identical filenames — the runner picks the directory from the active driver. Migrations are hand-written; nothing generates them, because nothing in the contract knows they exist.

### Secret resolution

`apps/api/src/secrets.ts` resolves secrets in this order, with in-process caching:

1. `process.env[NAME]` if set and non-empty
2. Google Secret Manager at `projects/$GCP_PROJECT/secrets/NAME/versions/latest` (only if `GCP_PROJECT` is set)
3. Returns `null` (or throws via `requireSecret`)

The GCP SDK is **dynamically imported** so local dev never pulls it in. Don't add a top-level import of `@google-cloud/secret-manager`. The same env-first pattern means `.env` always wins locally without any cloud creds — preserve this.

### Telemetry (off by default)

`apps/api/src/telemetry.ts` only imports OpenTelemetry packages when `HONEYCOMB_ENABLED=true`. All OTel deps are in `optionalDependencies` and are dynamic-imported. Cold-start cost is zero when disabled — preserve this by keeping all OTel imports inside the `initTelemetry` function body.

### Auth boundary

Auth is declared with standard OpenAPI `security` / `securitySchemes`. The root `security` block makes the API **secure by default**; an operation opts out with `security: []`. The generated wrapper enforces it before any handler runs, so on a secured operation `ctx.user` is non-null by construction and a handler never checks. How a session is established is not described by the contract — `app.ts` supplies a `resolveSession` function, which is the only thing the generated layer knows about auth.

`better-auth` mounts itself at `/api/auth/*` in `app.ts`, **before** the contract routes, so it wins over them. Contract routes are registered before `mountStatic` so `/api/*` always wins over the SPA fallback. better-auth is not described by the contract and manages its own tables.

### Code style

- Functional TypeScript: `export const fn = (...) => ...`, no classes for app logic. Lit components are the exception.
- Strict tsconfig — `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`. Imports of types must use `import type`.
- ESM throughout; relative imports include the `.js` extension (TypeScript with `moduleResolution: Bundler` requires this for emitted JS to resolve).
- `apps/api/src/lib/result.ts` exports `Result<T,E>` helpers (`ok`, `err`, `tryCatch`). Use these instead of throwing for expected error paths.
- Shared types come from the contract. `packages/shared/src/index.ts` only re-exports `./generated/contract.js` — adding a hand-written type there that also appears in the contract is how drift starts.
- The browser talks to the API through the generated client (`apps/web/src/generated/client.ts`), which maps wire types back to domain types. Do not hand-roll `fetch` calls against contract paths.

## Deploy notes

`pnpm run deploy` runs `gcloud run deploy --source .`, which builds the `Dockerfile`. It does not migrate the database. `cloudbuild.yaml` is a separate, optional path. The GitHub Actions deploy workflow (`.github/workflows/deploy.yml`) uses Workload Identity Federation — no JSON keys. It re-applies `infra/artifact-registry-cleanup.json` on every run, so editing that JSON is the way to update the AR retention policy.

Before deploying, the workflow runs `node dist/migrate.js` from the new image as the Cloud Run job `scaling-setup-migrate`; a failure stops the deploy. The old revision serves traffic while it runs, so a migration must not break the code already deployed: drop or rename a column in a later deploy than the one that stops using it.

Cloud Run env vars set on the service (`GCP_PROJECT`, `BETTER_AUTH_BASE_URL`) are required; everything else can come from Secret Manager. Min instances stays at 0 (scales to zero when idle).
