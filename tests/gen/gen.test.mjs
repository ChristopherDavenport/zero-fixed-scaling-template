// Compiles the generated server code for tests/gen/contract.yaml under the
// repository's own strict settings, then sends requests through it. The no-drift
// gate cannot see a generator bug: wrong output is still consistent output.

import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { load } from '../../tools/gen/lib/spec.mjs'
import { emitTypes } from '../../tools/gen/lib/emit-types.mjs'
import { emitRoutes } from '../../tools/gen/lib/emit-routes.mjs'
import { emitValidate } from '../../tools/gen/lib/emit-validate.mjs'
import { emitClient } from '../../tools/gen/lib/emit-client.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')
let dir
let app
let received

before(async () => {
  // Inside apps/api, so that the generated code finds hono.
  dir = mkdtempSync(join(root, 'apps/api/.gen-test-'))
  const m = load(join(here, 'contract.yaml'))
  m.sharedPkg = '.'
  const files = {
    'generated/contract.ts': emitTypes(m),
    'validate.ts': emitValidate(m),
    'routes.ts': emitRoutes(m),
    'client.ts': emitClient(m),
  }
  mkdirSync(join(dir, 'generated'))
  for (const [f, content] of Object.entries(files)) writeFileSync(join(dir, f), content)

  const base = ts.readConfigFile(join(root, 'tsconfig.base.json'), ts.sys.readFile).config
  const { options } = ts.convertCompilerOptionsFromJson(
    { ...base.compilerOptions, lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [] },
    root,
  )
  const program = ts.createProgram(Object.keys(files).map((f) => join(dir, f)), options)
  const problems = [...ts.getPreEmitDiagnostics(program), ...program.emit().diagnostics]
  assert.equal(
    problems.length,
    0,
    ts.formatDiagnostics(problems, {
      getCurrentDirectory: () => dir,
      getCanonicalFileName: (f) => f,
      getNewLine: () => '\n',
    }),
  )

  const { buildContractRoutes } = await import(pathToFileURL(join(dir, 'routes.js')).href)
  app = buildContractRoutes({
    resolveSession: async () => null,
    handlers: {
      createReminder: async ({ body }) => {
        received = body
        return { id: 'r1', ...body }
      },
    },
  })
})

after(() => dir && rmSync(dir, { recursive: true, force: true }))

const post = (body) =>
  app.request('/reminders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const at = '2026-01-02T03:04:05.000Z'

test('a handler receives date-times as Dates, at every depth', async () => {
  const sent = { dueAt: at, note: 'n', snoozedUntil: at, history: [at], repeat: { until: at } }
  const res = await post(sent)
  assert.equal(res.status, 201)
  const date = new Date(at)
  assert.deepEqual(received, {
    dueAt: date, note: 'n', snoozedUntil: date, history: [date], repeat: { until: date },
  })
  assert.deepEqual(await res.json(), { id: 'r1', ...sent })
})

test('an absent optional property stays absent', async () => {
  const res = await post({ dueAt: at })
  assert.equal(res.status, 201)
  assert.deepEqual(Object.keys(received), ['dueAt'])
  assert.deepEqual(await res.json(), { id: 'r1', dueAt: at })
})

test('an invalid date-time is a 400 and never reaches the handler', async () => {
  received = undefined
  for (const body of [{ dueAt: 'soon' }, { dueAt: at, history: [at, 'soon'] }, { dueAt: at, history: [1] }])
    assert.equal((await post(body)).status, 400)
  assert.equal(received, undefined)
})
