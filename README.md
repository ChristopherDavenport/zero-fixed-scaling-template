# scaling-setup

A zero-fixed-cost template for hobby web apps. The whole stack runs locally with no cloud dependencies, and deploys to a single Cloud Run service that scales to zero when idle.

## Use this template

This is a [GitHub template repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-repository-from-a-template) — click **Use this template** at the top of the repo page on GitHub to get a fresh repo with clean history.

If you'd rather scaffold from the command line:

```sh
npx giget gh:ChristopherDavenport/zero-fixed-scaling-template my-app
cd my-app && git init
```

Either way, rename the package in `package.json` and the workspace packages, then follow [Local development](#local-development) below.

## The contract

`contract/openapi.yaml` is the source of truth for the HTTP surface — paths,
auth, request and response shapes. `pnpm gen` projects it into wire and domain
types, request validation, validated Hono routes, a typed browser client, and a
black-box conformance suite. Four CI gates keep it honest: lint, no-drift,
typecheck, and conformance against a running server.

**The contract describes the wire and nothing else.** Storage is hand-written
and lives in `apps/api/src/db.ts` and `apps/api/migrations/`. The generated
route layer is given a `Handlers` object and a `resolveSession` function; it has
no database. Renaming a column, adding an index or denormalizing a table is a
change to the implementation alone — the contract does not move and neither
does `info.version`.

`apps/api/src/handlers.ts` implements `Handlers` and is the only place the two
layers meet. Signatures come from the contract, so a handler cannot answer with
an undeclared shape or status; how it produces its answer is entirely its own
business.

See [contract/CONTRACT.md](contract/CONTRACT.md) for the format, the extension
vocabulary, the lint rules, and the gates.

```sh
pnpm gen               # regenerate everything from the contract
pnpm contract:lint     # is the contract well-formed?
pnpm contract:check    # is anything stale or hand-edited?
pnpm test:contract     # does the RUNNING service obey the contract?
pnpm docs:vendor       # vendor the openish bundle for /docs
```

### API reference at `/docs`

The contract is served at `/openapi.json` and rendered at `/docs` by
[openish](https://github.com/ChristopherDavenport/openish) — Lit web components,
so the reference costs no second framework on a frontend that is already Lit.
The page is a second Vite entry rather than a route in the SPA, so the app
bundle never pays for the renderer.

Conformance asserts that the document served at `/openapi.json` declares exactly
the operations the suite exercises, so a published reference cannot drift from
the service.

openish is not on npm yet; until it is, point the vendor script at a local build
(otherwise the build emits a placeholder page that says so):

```sh
OPENISH_DIST=~/coding/openish/packages/elements/dist/standalone.js pnpm docs:vendor
```

## Stack

- **Frontend** — Lit + Vite, built to static assets
- **Backend** — Hono on Node 22, functional TypeScript
- **Database** — Turso (libSQL) or Neon (Postgres), selected by `DATABASE_URL` scheme; local SQLite file in dev
- **Auth** — better-auth (email/password) on top of Kysely
- **Secrets** — Google Secret Manager in prod, `.env` in dev
- **Telemetry** — OpenTelemetry → Honeycomb, gated on `HONEYCOMB_ENABLED`
- **Hosting** — single Cloud Run service serving both API and static assets
- **Contract** — OpenAPI 3.1 as law for the wire; types, validation, routes, client and conformance tests are generated. Storage stays hand-written.

## Layout

```
contract/
  openapi.yaml  THE LAW (the wire) — the only file you edit to change the API
  CONTRACT.md   format spec, the wire/storage boundary, lint rules, the gates
tools/gen/      the contract compiler
apps/
  api/          Hono backend, also serves built web assets
    src/handlers.ts   implements the contract; the only wire<->storage seam
    src/db.ts         storage schema — hand-written, NOT from the contract
    migrations/       hand-written, both dialects
  web/          Lit frontend
    docs.html         generated reference page (openish), a 2nd Vite entry
    public/           openapi.json (generated) + openish.js (vendored)
packages/
  shared/       wire + domain types, re-exported from the contract
tests/contract/ black-box conformance suite
```

## Local development

Requires Node 22.15 or later and pnpm 9.

```sh
cp .env.example .env
# generate a real auth secret
sed -i "s|replace-me-with-a-32-byte-random-string|$(openssl rand -base64 32)|" .env

pnpm install
pnpm migrate           # create tables in ./local.db
pnpm dev               # api on :8080, vite on :5173
```

Open <http://localhost:5173>. Vite proxies `/api/*` to the API server. No GCP credentials are needed locally — the secrets layer reads from `.env`.

### Testing the Postgres path locally

The default `DATABASE_URL=file:./local.db` exercises the libSQL driver. To exercise the Postgres driver against a real Postgres (matches the Neon prod path), use the bundled `compose.yml`:

```sh
pnpm db:pg:up        # starts postgres:16-alpine on :5432, waits for ready
DATABASE_URL=postgres://postgres:postgres@localhost:5432/scaling pnpm migrate
DATABASE_URL=postgres://postgres:postgres@localhost:5432/scaling pnpm dev
# pnpm db:pg:down    # stop (keeps data)
# pnpm db:pg:reset   # stop and wipe the pgdata volume
```

Either set `DATABASE_URL` in `.env` or prefix per-command. Driver is detected from the URL scheme — no source changes needed.

## Production-like local run (single container)

```sh
docker build -t scaling-setup .

# create the tables (once, and after adding a migration)
docker run --rm \
  -e DATABASE_URL=file:/data/local.db \
  -e BETTER_AUTH_SECRET=unused-by-migrations \
  -v $(pwd)/data:/data \
  scaling-setup node dist/migrate.js

docker run --rm -p 8080:8080 \
  -e DATABASE_URL=file:/data/local.db \
  -e BETTER_AUTH_SECRET=$(openssl rand -base64 32) \
  -e BETTER_AUTH_BASE_URL=http://localhost:8080 \
  -v $(pwd)/data:/data \
  scaling-setup
```

Visit <http://localhost:8080>. Same flows as dev, but the API now serves the built Lit assets.

## Deploy to Cloud Run

One-time setup (replace `$PROJECT`):

```sh
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com

# Pick a database (Turso libSQL or Neon Postgres), then store all secrets:
#   Turso  → DATABASE_URL=libsql://<db>.turso.io  + DATABASE_AUTH_TOKEN=<turso token>
#   Neon   → DATABASE_URL=postgres://user:pw@host/db (DATABASE_AUTH_TOKEN unused)
for name in DATABASE_URL DATABASE_AUTH_TOKEN BETTER_AUTH_SECRET HONEYCOMB_API_KEY; do
  printf "%s" "<value>" | gcloud secrets create $name --data-file=-
done

# Grant Cloud Run's runtime SA access to all secrets (replace SA email):
gcloud projects add-iam-policy-binding $PROJECT \
  --member=serviceAccount:$PROJECT-compute@developer.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor
```

Create the tables, before the first deploy and whenever you add a migration. This runs from your machine against the production database, with the rest of the config from `.env`:

```sh
DATABASE_URL=<production url> DATABASE_AUTH_TOKEN=<turso token, if any> pnpm migrate
```

Deploy (`run` matters: bare `pnpm deploy` is a pnpm builtin and fails):

```sh
pnpm run deploy   # gcloud run deploy --source .
```

The runtime resolves any unset env var via Secret Manager. Set `GCP_PROJECT` and `BETTER_AUTH_BASE_URL` (your Cloud Run URL) on the service. Min instances stays at 0.

### Artifact Registry image hygiene

Cloud Run is free at idle, but **Artifact Registry storage is metered continuously** (free up to 0.5 GB per region). Each image is ~150–200 MB, so a few unpruned builds will push you onto the paid tier ($0.10/GB-month).

This repo ships an Artifact Registry cleanup policy at `infra/artifact-registry-cleanup.json` that deletes every image older than 7 days, except the 3 most recent. Apply it once after creating the registry:

```sh
gcloud artifacts repositories set-cleanup-policies scaling-setup \
  --location=us-central1 \
  --policy=infra/artifact-registry-cleanup.json
```

The deploy workflow re-applies this on every run, so editing the JSON is enough to update the policy.

## CI/CD with GitHub Actions

Two workflows live in `.github/workflows/`:

- **`ci.yml`** — runs on every PR and push: the four contract gates and a build, then the conformance suite again against the container image. No GCP creds needed.
- **`deploy.yml`** — runs on push to `main`: validates, then builds the image, pushes to Artifact Registry, runs the database migrations as a Cloud Run job, deploys to Cloud Run, and re-applies the cleanup policy. Authenticates to GCP via Workload Identity Federation (no long-lived JSON keys).

### One-time GCP setup

Run once per project. Substitute your values for `$PROJECT` and `$GH_REPO` (e.g. `chris/scaling-setup`).

```sh
PROJECT=your-gcp-project
GH_REPO=your-github-org/scaling-setup
REGION=us-central1
PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')

gcloud config set project $PROJECT
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  iamcredentials.googleapis.com \
  secretmanager.googleapis.com

# Service account that GitHub Actions will impersonate
gcloud iam service-accounts create gha-deployer \
  --display-name="GitHub Actions deployer"

SA=gha-deployer@$PROJECT.iam.gserviceaccount.com

for role in roles/run.admin \
            roles/iam.serviceAccountUser \
            roles/artifactregistry.writer \
            roles/artifactregistry.repoAdmin; do
  gcloud projects add-iam-policy-binding $PROJECT \
    --member=serviceAccount:$SA --role=$role
done

# Workload Identity Federation pool + provider scoped to this repo
gcloud iam workload-identity-pools create github \
  --location=global --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global --workload-identity-pool=github \
  --display-name="GitHub" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='$GH_REPO'"

gcloud iam service-accounts add-iam-policy-binding $SA \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$GH_REPO"

# Artifact Registry repo + cleanup policy
gcloud artifacts repositories create scaling-setup \
  --repository-format=docker --location=$REGION
gcloud artifacts repositories set-cleanup-policies scaling-setup \
  --location=$REGION --policy=infra/artifact-registry-cleanup.json

# Print the values you need to paste into GitHub
echo
echo "Add these to GitHub → Settings → Secrets and variables → Actions:"
echo "  GCP_PROJECT             = $PROJECT"
echo "  WIF_SERVICE_ACCOUNT     = $SA"
echo "  WIF_PROVIDER            = projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/github-provider"
echo "  BETTER_AUTH_BASE_URL    = https://<your-cloud-run-url>   # set after first deploy"
```

Also ensure the runtime secrets exist in Secret Manager (`DATABASE_URL`, `DATABASE_AUTH_TOKEN` if using Turso, `BETTER_AUTH_SECRET`, `HONEYCOMB_API_KEY`) and grant the Cloud Run runtime SA `roles/secretmanager.secretAccessor` on them — see the manual deploy section above.

Until `GCP_PROJECT`, `WIF_PROVIDER` and `WIF_SERVICE_ACCOUNT` are set as repository secrets, a push to `main` skips the deploy job and says so in the run summary.

After the first deploy, copy the deployed Cloud Run URL into the `BETTER_AUTH_BASE_URL` GitHub secret (or a custom domain) and re-run the workflow.

## Telemetry

Off by default. To enable, set on the service:

```
HONEYCOMB_ENABLED=true
HONEYCOMB_DATASET=scaling-setup-api
HONEYCOMB_SAMPLE_RATE=10        # 1-in-10 sampling
```

`HONEYCOMB_API_KEY` comes from Secret Manager. The OTel SDK is only imported when the flag is on, so cold-start cost is zero when disabled.

## Scripts

| script | what |
| --- | --- |
| `pnpm dev` | api + vite, watch mode |
| `pnpm build` | build everything |
| `pnpm typecheck` | tsc --noEmit across workspace |
| `pnpm migrate` | apply SQL migrations to current DB |
| `pnpm start` | run built api (serves built web assets) |
| `pnpm run deploy` | deploy to Cloud Run via `gcloud run deploy --source .` |
