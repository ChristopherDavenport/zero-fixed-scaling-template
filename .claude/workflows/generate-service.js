export const meta = {
  name: 'generate-service',
  description: 'Turn a plain-English brief into a running, contract-conformant service',
  whenToUse:
    'When you have a service idea and want the OpenAPI contract drafted, frozen, code generated from it, the judgment holes filled, and the whole thing verified against its own conformance suite. Pass { brief, service } as args.',
  phases: [
    { title: 'Draft', detail: 'three independent OpenAPI drafts from different angles' },
    { title: 'Judge', detail: 'score the drafts, synthesize one contract' },
    { title: 'Finalize', detail: 'loop until contract lint is clean, then freeze' },
    { title: 'Generate', detail: 'pnpm gen — deterministic, no model involved' },
    { title: 'Fill', detail: 'one agent per custom handler, plus fixtures and UI' },
    { title: 'Verify', detail: 'loop until all four gates are green' },
  ],
}

// ── inputs ──────────────────────────────────────────────────────────────────

const brief = args?.brief ?? 'A per-user notes service with search.'
const service = args?.service ?? 'service'
const MAX_LINT_ROUNDS = 4
const MAX_VERIFY_ROUNDS = 5

const FORMAT = `The contract format is specified in contract/CONTRACT.md — READ IT FIRST.
Non-negotiable rules from that document:
  - x-contract at the root with service name/slug
  - auth via standard \`security\` / \`securitySchemes\`; root-level \`security\` makes
    the API secure by default, and an operation opts out with \`security: []\`
  - an operation requiring a session declares a 401 response
  - every operation has a unique operationId and at least one success response
  - every response has a description; every non-204 response \$refs a NAMED schema
  - every >=400 response uses the ApiError schema
  - every object schema sets additionalProperties: false
  - server-supplied properties use standard \`readOnly: true\`
  - create-input schemas carry x-derived-from and never expose a readOnly property

THE BOUNDARY, which matters more than any of the above: this document describes
the WIRE. It must contain no table name, no column name, no index, and no query.
How a resource is stored is the implementation's business and changes without a
contract revision. If you find yourself wanting to say where something lives,
you are writing the wrong document.`

// ── schemas ─────────────────────────────────────────────────────────────────

const DRAFT = {
  type: 'object',
  additionalProperties: false,
  required: ['yaml', 'rationale', 'customOperations'],
  properties: {
    yaml: { type: 'string', description: 'The complete contract/openapi.yaml document.' },
    rationale: { type: 'string', description: 'Why this surface, in under 200 words.' },
    customOperations: {
      type: 'array',
      items: { type: 'string' },
      description: 'operationIds marked x-handler: custom, and nothing else.',
    },
  },
}

const SCORE = {
  type: 'object',
  additionalProperties: false,
  required: ['scores', 'best', 'graft'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['draft', 'total', 'notes'],
        properties: {
          draft: { type: 'integer' },
          total: { type: 'number', description: '0-10 overall.' },
          notes: { type: 'string' },
        },
      },
    },
    best: { type: 'integer', description: 'Index of the strongest draft.' },
    graft: {
      type: 'array',
      items: { type: 'string' },
      description: 'Specific ideas from the losing drafts worth merging into the winner.',
    },
  },
}

const CMD = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'output'],
  properties: {
    ok: { type: 'boolean', description: 'true only if the command exited 0.' },
    output: { type: 'string', description: 'Trailing output, at most 4000 chars.' },
  },
}

const run = (label, cmd, extra = '') =>
  agent(
    `Run exactly this, from the repository root, and report the result:\n\n    ${cmd}\n\n${extra}` +
      `\nDo not fix anything. Do not run any other command. Return ok=true only if it exited 0, ` +
      `and the trailing output either way.`,
    { label, schema: CMD, effort: 'low' },
  )

// ── 1. Draft ────────────────────────────────────────────────────────────────
// Three angles, not three retries. A wide solution space wants independent
// attempts from different starting points, not one attempt iterated.

phase('Draft')

const ANGLES = [
  {
    key: 'data-first',
    lead: 'Start from the data model. What entities exist, what owns what, what must be indexed? Derive the HTTP surface from the storage shape.',
  },
  {
    key: 'flow-first',
    lead: 'Start from the user flows. Walk the three things a person does most, end to end, and declare only the operations those flows need.',
  },
  {
    key: 'minimal',
    lead: 'Start from the smallest surface that is genuinely useful. Prefer fewer operations and fewer custom handlers; justify every operation you keep.',
  },
]

const drafts = await parallel(
  ANGLES.map((a) => () =>
    agent(
      `Draft an OpenAPI 3.1 contract for this service:\n\n${brief}\n\n` +
        `Service slug: ${service}\n\nANGLE: ${a.lead}\n\n${FORMAT}\n\n` +
        `Set x-contract.finalized to false — this is a draft, and a later phase freezes it. ` +
        `Return the complete YAML document.`,
      { label: `draft:${a.key}`, phase: 'Draft', schema: DRAFT },
    ),
  ),
).then((r) => r.filter(Boolean))

if (drafts.length === 0) return { error: 'every draft agent failed' }
log(`${drafts.length} drafts: ${drafts.map((d) => d.customOperations.length).join(', ')} custom operations each`)

// ── 2. Judge ────────────────────────────────────────────────────────────────
// Barrier is correct here: scoring is comparative, so it genuinely needs every
// draft at once.

phase('Judge')

const verdict = await agent(
  `Score these ${drafts.length} OpenAPI drafts for the same service.\n\nBRIEF: ${brief}\n\n` +
    drafts.map((d, i) => `── DRAFT ${i} (${ANGLES[i].key}) ──\n${d.rationale}\n\n${d.yaml}`).join('\n\n') +
    `\n\nScore each 0-10 on: does it satisfy the brief; is the surface minimal without being ` +
    `useless; are the x-handler kinds right (custom used ONLY where judgment is genuinely ` +
    `required — a custom handler that could have been a list/get/create/delete is a defect); ` +
    `does it obey every rule in contract/CONTRACT.md. Name the best, and list specific ideas ` +
    `from the others worth grafting onto it.`,
  { label: 'judge', schema: SCORE, effort: 'high' },
)

const winner = drafts[verdict?.best ?? 0] ?? drafts[0]
log(`winner: draft ${verdict?.best ?? 0}; grafting ${verdict?.graft?.length ?? 0} ideas`)

// ── 3. Finalize ─────────────────────────────────────────────────────────────
// Lint is deterministic and cheap; loop against it until it stops complaining.
// This is the cheapest possible feedback signal and it runs before any codegen.

phase('Finalize')

let lint = await agent(
  `Write this OpenAPI contract to contract/openapi.yaml, merging in the grafted ideas.\n\n` +
    `CONTRACT:\n${winner.yaml}\n\n` +
    `GRAFT FROM THE OTHER DRAFTS:\n${(verdict?.graft ?? []).map((g) => `  - ${g}`).join('\n') || '  (none)'}\n\n` +
    `Then run \`pnpm contract:lint\` and report whether it passed. Do not edit any other file.`,
  { label: 'write-contract', schema: CMD },
)

for (let round = 1; !lint?.ok && round <= MAX_LINT_ROUNDS; round++) {
  log(`lint round ${round}: still failing`)
  lint = await agent(
    `\`pnpm contract:lint\` is failing on contract/openapi.yaml:\n\n${lint?.output ?? '(no output)'}\n\n` +
      `Read contract/CONTRACT.md, fix contract/openapi.yaml, and re-run \`pnpm contract:lint\` ` +
      `until it passes. Edit ONLY contract/openapi.yaml.`,
    { label: `lint-fix:${round}`, schema: CMD },
  )
}

if (!lint?.ok) return { error: 'contract never passed lint', output: lint?.output }

const frozen = await agent(
  `Set x-contract.finalized to true in contract/openapi.yaml, then run \`pnpm contract:lint\` ` +
    `once more to confirm it still passes. Change nothing else.`,
  { label: 'freeze', schema: CMD },
)
if (!frozen?.ok) return { error: 'freeze failed', output: frozen?.output }
log('contract frozen')

// ── 4. Generate ─────────────────────────────────────────────────────────────
// No judgment here on purpose. Types, row mappers, migrations, routes,
// validation, the client and the conformance suite are all mechanical
// projections. A model that writes them by hand is a model that will drift.

phase('Generate')

const gen = await run('gen', 'pnpm gen')
if (!gen?.ok) return { error: 'codegen failed', output: gen?.output }

const holes = await agent(
  `Read apps/api/src/generated/routes.ts and return the exact list of operationIds in the ` +
    `\`CustomHandlers\` type — those are the only holes that need hand-written code. ` +
    `Return one operationId per line, nothing else.`,
  { label: 'find-holes', effort: 'low' },
)
const customOps = (holes ?? '').split('\n').map((s) => s.trim()).filter((s) => /^[a-zA-Z][\w]*$/.test(s))
log(`${customOps.length} custom handlers to implement: ${customOps.join(', ') || '(none)'}`)

// ── 5. Fill ─────────────────────────────────────────────────────────────────
// Three writer groups, split by which files they touch rather than by what
// would be convenient to run at once.
//
// No worktree isolation here, and there must not be. `pnpm gen` above writes
// apps/api/src/generated/ into the working tree WITHOUT committing it, and a
// fresh worktree -- branched from the default branch or from HEAD -- contains
// none of it. An isolated handler agent would be told to read
// generated/routes.ts in a tree where that file does not exist. Isolation has
// no way back either: an isolated agent's worktree cannot be read by any later
// agent, so everything Fill wrote would be discarded before Verify ran, and the
// repair loop below would silently redo it one gate failure at a time.
//
// So the writers share one tree and conflict is managed by who touches what.
// Every handler edits handlers.ts, db.ts and migrations/, so handlers run one
// after another. Fixtures and the UI touch neither, so they run alongside.
// No writer runs a gate: concurrent agents would typecheck each other's
// half-written files. Verify is the only authority on green.

phase('Fill')

const WROTE = {
  type: 'object',
  additionalProperties: false,
  required: ['done', 'files'],
  properties: {
    done: { type: 'boolean', description: 'false if the implementation was left incomplete.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Repo-relative paths written.' },
    notes: { type: 'string', description: 'Anything Verify needs to know. At most 500 chars.' },
  },
}

const SHARED_TREE =
  `Other agents write to this same working tree before and after you. Add what is yours and ` +
  `leave the rest alone: do not reformat, reorder, or rewrite code you did not add, and do not ` +
  `"tidy" a neighbouring handler. Do NOT run pnpm typecheck, pnpm test, or any other gate -- ` +
  `the tree is incomplete until every writer has finished, so a gate you run now reports someone ` +
  `else's unfinished work as your failure. Verify runs the gates once. Report the files you wrote.`

const fillHandler = (id) =>
  agent(
    `Implement the \`${id}\` handler in apps/api/src/handlers.ts.\n\n` +
      `Its argument and return types are fixed by apps/api/src/generated/routes.ts — read that ` +
      `file first. You may return the declared success type, or \`fail(status, code, message)\` ` +
      `with one of the error statuses the contract declares. Auth and validation already ran ` +
      `before your code is reached; do not repeat them.\n\n` +
      `Storage is NOT described by the contract. Add whatever tables you need by hand: a ` +
      `migration in BOTH apps/api/migrations/sqlite/ and apps/api/migrations/postgres/ with ` +
      `identical filenames, and the row type in apps/api/src/db.ts. Map rows to the contract's ` +
      `domain type explicitly in handlers.ts, and never let a row type escape that file. ` +
      `Never write a raw timestamp — use toDate / toDbTimestamp.\n\n` +
      `Name your migration files for the \`${id}\` operation specifically. Another handler agent ` +
      `is adding migrations to the same directories, and two agents choosing the same filename ` +
      `is a collision neither of you will see.\n\n` +
      `Match the surrounding style: functional TypeScript, arrow consts, no classes, ` +
      `\`import type\` for types, \`.js\` extensions on relative imports.\n\n${SHARED_TREE}`,
    { label: `handler:${id}`, phase: 'Fill', schema: WROTE },
  )

const fillFixtures = () =>
  agent(
    `Write tests/contract/fixtures.mjs. Read tests/contract/operations.json for the operation ` +
      `list and tests/contract/contract.test.mjs for how fixtures are consumed.\n\n` +
      `One entry per operationId, returning the request to send, or null to skip. ` +
      `Operations run in contract order and \`ctx.created[operationId]\` holds the parsed 2xx ` +
      `body of any earlier one, so a delete fixture reuses the id its create fixture produced. ` +
      `Cover EVERY operation — an operation without a fixture is reported as unverified.\n\n` +
      `You own tests/contract/fixtures.mjs and nothing else. ${SHARED_TREE}`,
    { label: 'fixtures', phase: 'Fill', schema: WROTE },
  )

const fillUi = () =>
  agent(
    `Build the Lit UI in apps/web/src for this service:\n\n${brief}\n\n` +
      `Use the generated typed client at apps/web/src/generated/client.ts — do NOT hand-roll ` +
      `fetch calls, and do NOT add types that duplicate the contract. Keep the existing ` +
      `auth flow in apps/web/src/api.ts.\n\n` +
      `You own apps/web/src and nothing else. The API handlers are being written concurrently, ` +
      `so build against the contract and the generated client rather than against whatever ` +
      `handlers.ts happens to contain right now. ${SHARED_TREE}`,
    { label: 'ui', phase: 'Fill', schema: WROTE },
  )

// The handler chain is serial inside one thunk; fixtures and UI run beside it.
// Wall clock is the handler chain, which is the part that genuinely cannot
// overlap itself.
const [handlerResults, fixturesResult, uiResult] = await parallel([
  async () => {
    const out = []
    for (const id of customOps) out.push(await fillHandler(id))
    return out
  },
  () => fillFixtures(),
  () => fillUi(),
])

const filled = [...(handlerResults ?? []), fixturesResult, uiResult]
const written = filled.filter(Boolean).flatMap((r) => r.files ?? [])
const failed = filled.filter((r) => r && r.done === false).length
const missing = filled.filter((r) => !r).length

log(
  `fill complete: ${filled.filter(Boolean).length - failed} clean, ${failed} incomplete` +
    `${missing ? `, ${missing} writer(s) returned nothing` : ''} — ${written.length} files written`,
)

// ── 6. Verify ───────────────────────────────────────────────────────────────
// The four gates from contract/CONTRACT.md. The loop runs until they are green,
// not until an agent believes it is finished. This is the phase that decides
// whether the whole run produced a service or produced plausible-looking files.

phase('Verify')

const GATES = [
  { name: 'contract lint', cmd: 'pnpm contract:lint' },
  { name: 'no drift', cmd: 'pnpm contract:check' },
  { name: 'types', cmd: 'pnpm typecheck' },
  { name: 'conformance', cmd: 'pnpm migrate && (pnpm start &) && sleep 3 && pnpm test:contract' },
]

let green = false
const history = []

for (let round = 1; round <= MAX_VERIFY_ROUNDS && !green; round++) {
  const results = []
  for (const gate of GATES) {
    const r = await run(`${gate.name}:${round}`, gate.cmd)
    results.push({ gate: gate.name, ...r })
    if (!r?.ok) break // a later gate cannot be meaningful once an earlier one fails
  }
  const broken = results.find((r) => !r.ok)
  history.push({ round, broken: broken?.gate ?? null })

  if (!broken) { green = true; break }

  log(`round ${round}: ${broken.gate} failing`)
  await agent(
    `Gate "${broken.gate}" is failing:\n\n    ${GATES.find((g) => g.name === broken.gate).cmd}\n\n` +
      `${broken.output}\n\n` +
      `Fix it. Read contract/CONTRACT.md first.\n\n` +
      `HARD RULE: never edit a file whose header says "@generated". If the generated output is ` +
      `wrong, the contract is wrong — fix contract/openapi.yaml and re-run \`pnpm gen\`. ` +
      `Editing generated code makes gate 2 fail on the next round, so it cannot help you.\n\n` +
      `Re-run the failing command until it passes.`,
    { label: `repair:${round}:${broken.gate}`, phase: 'Verify' },
  )
}

// No silent caps: say plainly whether this converged.
if (!green) log(`NOT GREEN after ${MAX_VERIFY_ROUNDS} rounds — see history`)

return {
  service,
  green,
  customOperations: customOps,
  judged: verdict?.scores ?? [],
  verifyHistory: history,
  unfilled: failed + missing,
  filesWritten: written,
}
