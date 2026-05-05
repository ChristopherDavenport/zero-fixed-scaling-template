# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```sh
pnpm dev               # api on :8080 + vite on :5173 (proxies /api to api)
pnpm build             # builds web then api (web build must exist before api dist runs)
pnpm typecheck         # tsc --noEmit across all workspaces
pnpm migrate           # apply SQL migrations from migrations/{driver}/ to current DATABASE_URL
pnpm start             # run built api (also serves built web assets)
pnpm deploy            # gcloud run deploy --source .

pnpm db:pg:up          # start local postgres:16 on :5432, wait for ready
pnpm db:pg:down        # stop (keeps data)
pnpm db:pg:reset       # stop and wipe pgdata volume
```

Filter to a single workspace: `pnpm --filter @scaling-setup/api <script>` (or `web`). There is no test runner configured.

Node 22 + pnpm 9 are required. The `dev` and `migrate` scripts in `apps/api` use `tsx --env-file=../../.env`, so editing root `.env` reloads the api process automatically.

## Architecture

### Single Cloud Run service, two apps

`apps/api` (Hono) and `apps/web` (Lit + Vite) deploy as one container. In production, the api process serves built web assets via `apps/api/src/static.ts` with an SPA fallback to `index.html`. The Dockerfile preserves the monorepo layout (`/app/api`, `/app/web`) so that `static.ts`'s relative path `../../web/dist` resolves identically in dev (tsx), built (`apps/api/dist`), and container — **don't flatten this layout**.

In dev, Vite serves the frontend on `:5173` and proxies `/api/*` to the api on `:8080` (see `apps/web/vite.config.ts`).

### Database driver selection

A single `DATABASE_URL` selects the driver via `detectDriver` in `apps/api/src/config.ts`:

- `file:` / `libsql:` / `ws:` / `wss:` → libSQL (local SQLite file or Turso)
- `postgres:` / `postgresql:` → Postgres (local docker or Neon)

`apps/api/src/db.ts` exposes a unified `Db` interface (`{ driver, kysely, executeScript, close }`). Both drivers share Kysely, so query code works across both, **except for timestamp columns**: libSQL stores ms epochs as `INTEGER`, Postgres uses `TIMESTAMPTZ`. Always read with `toDate(row.col)` and write with `toDbTimestamp(db.driver, Date.now())`. Never compare or insert raw timestamps.

`better-auth` is wired with its own driver flag (`type: 'sqlite' | 'postgres'`) in `auth.ts`. It manages its own tables; the app-level migration runner does not touch them.

Migrations live in two parallel directories: `apps/api/migrations/sqlite/` and `apps/api/migrations/postgres/`. Each driver's directory is applied independently. **Adding a new migration means writing both a sqlite `.sql` file and a postgres `.sql` file** with identical filenames — the runner picks the right directory based on the active driver. The runner (`migrate.ts`) records applied migrations in `_migrations` and is idempotent.

### Secret resolution

`apps/api/src/secrets.ts` resolves secrets in this order, with in-process caching:

1. `process.env[NAME]` if set and non-empty
2. Google Secret Manager at `projects/$GCP_PROJECT/secrets/NAME/versions/latest` (only if `GCP_PROJECT` is set)
3. Returns `null` (or throws via `requireSecret`)

The GCP SDK is **dynamically imported** so local dev never pulls it in. Don't add a top-level import of `@google-cloud/secret-manager`. The same env-first pattern means `.env` always wins locally without any cloud creds — preserve this.

### Telemetry (off by default)

`apps/api/src/telemetry.ts` only imports OpenTelemetry packages when `HONEYCOMB_ENABLED=true`. All OTel deps are in `optionalDependencies` and are dynamic-imported. Cold-start cost is zero when disabled — preserve this by keeping all OTel imports inside the `initTelemetry` function body.

### Auth boundary

Routes that need a user call `requireUser(auth, c.req.raw)` which returns `{ id }` or a 401 `Response`. Pattern in `routes/notes.ts`:

```ts
const user = await requireUser(auth, c.req.raw)
if (user instanceof Response) return user
```

`better-auth` mounts itself at `/api/auth/*` in `app.ts`. App routes are registered before `mountStatic` so `/api/*` always wins over the SPA fallback.

### Code style

- Functional TypeScript: `export const fn = (...) => ...`, no classes for app logic. Lit components are the exception.
- Strict tsconfig — `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`. Imports of types must use `import type`.
- ESM throughout; relative imports include the `.js` extension (TypeScript with `moduleResolution: Bundler` requires this for emitted JS to resolve).
- `apps/api/src/lib/result.ts` exports `Result<T,E>` helpers (`ok`, `err`, `tryCatch`). Use these instead of throwing for expected error paths.
- Shared types between api and web go in `packages/shared/src/index.ts`. Both apps depend on it via `workspace:*`.

## Deploy notes

`pnpm deploy` runs `gcloud run deploy --source .` and uses `cloudbuild.yaml` + `Dockerfile`. The GitHub Actions deploy workflow (`.github/workflows/deploy.yml`) uses Workload Identity Federation — no JSON keys. It re-applies `infra/artifact-registry-cleanup.json` on every run, so editing that JSON is the way to update the AR retention policy.

Cloud Run env vars set on the service (`GCP_PROJECT`, `BETTER_AUTH_BASE_URL`) are required; everything else can come from Secret Manager. Min instances stays at 0 (scales to zero when idle).
