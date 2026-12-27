#!/usr/bin/env node
// The contract compiler.
//
//   pnpm gen             regenerate every projection of contract/openapi.yaml
//   pnpm contract:lint   lint only; never writes
//   pnpm contract:check   regenerate in memory and fail if disk differs
//
// `--check` is the gate that makes the output finalized: CI runs it, so a
// hand-edit to any generated file, or a contract change someone forgot to
// regenerate, fails the build instead of shipping.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { load, lint } from './lib/spec.mjs'
import { emitTypes } from './lib/emit-types.mjs'
import { emitDocs } from './lib/emit-docs.mjs'
import { emitRoutes } from './lib/emit-routes.mjs'
import { emitClient } from './lib/emit-client.mjs'
import { emitOperations, schemaBundle } from './lib/emit-schemas.mjs'
import { emitValidate } from './lib/emit-validate.mjs'
import { emitRunner, emitFixtureStub } from './lib/emit-tests.mjs'
import { parse } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CONTRACT = join(ROOT, 'contract', 'openapi.yaml')
const LOCK = join(ROOT, 'contract', '.contract-lock.json')

const args = new Set(process.argv.slice(2))
const CHECK = args.has('--check')
const LINT_ONLY = args.has('--lint-only')

const sha = (s) => createHash('sha256').update(s).digest('hex')
const rel = (p) => relative(ROOT, p).replace(/\\/g, '/')

if (LINT_ONLY) {
  const errs = lint(parse(readFileSync(CONTRACT, 'utf8')))
  if (errs.length) {
    console.error(`contract lint failed (${errs.length}):`)
    for (const e of errs) console.error(`  - ${e}`)
    process.exit(1)
  }
  console.log('contract lint: clean')
  process.exit(0)
}

const m = load(CONTRACT)
m.sharedPkg = JSON.parse(readFileSync(join(ROOT, 'packages', 'shared', 'package.json'), 'utf8')).name

const targets = [
  [join(ROOT, 'packages/shared/src/generated/contract.ts'), emitTypes(m)],
  [join(ROOT, 'apps/api/src/generated/validate.ts'), emitValidate(m)],
  [join(ROOT, 'apps/api/src/generated/routes.ts'), emitRoutes(m)],
  [join(ROOT, 'apps/web/src/generated/client.ts'), emitClient(m)],
  // The contract as a served document. Vite copies public/ to dist/, so this
  // lands at /openapi.json in dev, in the container, and in production — which
  // is what the docs page reads, and what any consumer can generate a client
  // from. Generated, so the document a reader sees cannot drift from the
  // document the conformance suite tests against.
  [join(ROOT, 'apps/web/public/openapi.json'), JSON.stringify(m.spec, null, 2) + '\n'],
  [join(ROOT, 'apps/web/docs.html'), emitDocs(m)],
  [join(ROOT, 'tests/contract/schemas.json'), JSON.stringify(schemaBundle(m), null, 2) + '\n'],
  [join(ROOT, 'tests/contract/operations.json'), emitOperations(m)],
  [join(ROOT, 'tests/contract/contract.test.mjs'), emitRunner()],
]

// Written once, then left alone — fixtures are judgment, not projection.
const once = [[join(ROOT, 'tests/contract/fixtures.mjs'), emitFixtureStub(m)]]

if (CHECK) {
  const drift = targets.filter(([p, content]) => !existsSync(p) || readFileSync(p, 'utf8') !== content)
  const lock = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, 'utf8')) : null
  const specDrift = lock && lock.contractSha !== sha(m.source)

  if (drift.length || specDrift) {
    console.error('contract check FAILED — generated output does not match the contract.\n')
    if (specDrift) console.error(`  contract/openapi.yaml changed since the lock was written`)
    for (const [p] of drift) console.error(`  stale or hand-edited: ${rel(p)}`)
    console.error('\nRun `pnpm gen` and commit the result.')
    process.exit(1)
  }
  console.log(`contract check: clean (${targets.length} generated files, sha ${sha(m.source).slice(0, 12)})`)
  process.exit(0)
}

for (const [p, content] of targets) {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, content)
  console.log(`  wrote ${rel(p)}`)
}
for (const [p, content] of once) {
  if (existsSync(p)) { console.log(`  kept  ${rel(p)} (hand-written)`); continue }
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, content)
  console.log(`  wrote ${rel(p)} (stub — fill this in)`)
}

writeFileSync(
  LOCK,
  JSON.stringify(
    {
      contract: 'contract/openapi.yaml',
      contractSha: sha(m.source),
      version: m.spec.info.version,
      service: m.service,
      operations: m.operations.length,
      files: Object.fromEntries(targets.map(([p, c]) => [rel(p), sha(c)])),
    },
    null,
    2,
  ) + '\n',
)
console.log(`  wrote ${rel(LOCK)}`)
console.log(`\n${m.operations.length} operations, contract sha ${sha(m.source).slice(0, 12)}`)
