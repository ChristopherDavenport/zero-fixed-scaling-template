// apps/api/src/generated/routes.ts
//
// The wire layer, and nothing else. What it does for every declared operation:
// routing (static segments before templated ones), the session gate, request
// body and query-string validation, wire -> domain mapping of the body, domain ->
// wire mapping of the result, the declared status code, and the error envelope.
//
// What it deliberately does NOT do is touch storage. It receives a `Handlers`
// object and a `resolveSession` function; it has no database, no query, and no
// opinion about how any handler produces its answer. That seam is the whole
// point — storage evolves without a contract revision, and the contract
// evolves without a migration.
//
// Each handler's argument and return types come from the contract, so an
// implementation cannot answer with an undeclared shape or an undeclared
// status. It returns the declared success type, or `fail(...)` with one of the
// error codes the contract lists for that operation. The 401 path never
// reaches it.

import { naming, deref, refName } from './spec.mjs'
import { differs } from './emit-types.mjs'

const { camel, pascal } = naming

// domain value -> wire value, for a response schema node
const toWireExpr = (m, schema, expr) => {
  const r = refName(schema)
  if (r) return differs(m, r) ? `${camel(r)}ToWire(${expr})` : expr
  const d = deref(m.spec, schema)
  if (d?.type === 'array') {
    const ir = refName(d.items)
    if (ir && differs(m, ir)) return `${expr}.map(${camel(ir)}ToWire)`
  }
  return expr
}

// A validated body is still wire-shaped: its date-times are strings. When that
// differs from the domain type, the handler must get the mapped value.
const bodyDiffers = (m, op) => Boolean(op.body?.ref) && differs(m, op.body.ref)

const usedMappers = (m) => {
  const names = new Set()
  for (const op of m.operations) {
    if (bodyDiffers(m, op)) names.add(`${camel(op.body.ref)}FromWire`)
    for (const res of op.responses) {
      const r = refName(res.schema)
      if (r && differs(m, r)) names.add(`${camel(r)}ToWire`)
      const d = res.schema ? deref(m.spec, res.schema) : null
      const ir = d?.type === 'array' ? refName(d.items) : null
      if (ir && differs(m, ir)) names.add(`${camel(ir)}ToWire`)
    }
  }
  return [...names].sort()
}

const usedDomainTypes = (m) => {
  const names = new Set()
  for (const op of m.operations) {
    for (const res of op.responses) {
      const r = refName(res.schema)
      if (r) names.add(r)
      const d = res.schema ? deref(m.spec, res.schema) : null
      if (d?.type === 'array' && refName(d.items)) names.add(refName(d.items))
    }
    if (op.body?.ref) names.add(op.body.ref)
    if (bodyDiffers(m, op)) names.add(`Wire${op.body.ref}`)
  }
  return [...names].sort()
}

const validateImports = (m) => {
  const values = new Set()
  const types = new Set()
  for (const op of m.operations) {
    if (op.body?.ref) values.add(`validate${op.body.ref}`)
    if (op.params.some((p) => p.in === 'query')) {
      values.add(`read${pascal(op.id)}Query`)
      types.add(`${pascal(op.id)}Query`)
    }
  }
  return [
    ...(types.size ? [`import type { ${[...types].sort().join(', ')} } from './validate.js'`] : []),
    ...(values.size ? [`import { ${[...values].sort().join(', ')} } from './validate.js'`] : []),
  ]
}

// ── the handler surface ─────────────────────────────────────────────────────

const handlerTypes = (m) => {
  const out = []
  const entries = []
  for (const op of m.operations) {
    const N = pascal(op.id)
    const q = op.params.filter((p) => p.in === 'query')
    const path = op.params.filter((p) => p.in === 'path')
    const ctx = [
      `  /** ${op.secured ? 'The authenticated caller. The 401 was already returned if absent.' : 'Always null — this operation declares no security requirement.'} */`,
      `  readonly user: ${op.secured ? 'Principal' : 'null'}`,
      ...(op.body ? [`  readonly body: ${op.body.ref}`] : []),
      ...(q.length ? [`  readonly query: ${N}Query`] : []),
      ...(path.length
        ? [`  readonly params: { ${path.map((p) => `readonly ${p.name}: ${p.ts}`).join('; ')} }`]
        : []),
      `  /** The raw request, for anything the contract does not model. */`,
      `  readonly req: Request`,
    ]
    out.push(`export type ${N}Ctx = {`, ...ctx, `}`, ``)

    // 401 is the wire layer's job, so a handler never constructs one.
    const failStatuses = op.responses.filter((r) => r.status >= 400 && r.status !== 401).map((r) => r.status)
    const ret = op.success.status === 204 ? 'void' : op.success.tsDomain
    entries.push(
      `  /** ${op.method} ${m.basePath}${op.path}${op.summary ? ` — ${op.summary}` : ''} */`,
      `  readonly ${op.id}: (ctx: ${N}Ctx) => Promise<${[ret, ...failStatuses.map((s) => `Fail<${s}>`)].join(' | ')}>`,
    )
  }
  out.push(
    `/**`,
    ` * Every operation in the contract. This is the entire hand-written server`,
    ` * surface: implement it however you like — a database, a cache, another`,
    ` * service, a constant. The contract has no opinion, and neither does this`,
    ` * file.`,
    ` */`,
    `export type Handlers = {`,
    ...entries,
    `}`,
    ``,
  )
  return out
}

// ── route bodies ────────────────────────────────────────────────────────────

const routeBody = (m, op) => {
  const lines = []
  if (op.secured) {
    lines.push(
      `      const user = await deps.resolveSession(c.req.raw)`,
      `      if (!user) return jsonError(c, 401, 'unauthenticated', 'sign in to continue')`,
    )
  }
  if (bodyDiffers(m, op)) {
    lines.push(
      `      const wire = await readJson<Wire${op.body.ref}>(c, validate${op.body.ref})`,
      `      if (wire instanceof Response) return wire`,
      `      const body = ${camel(op.body.ref)}FromWire(wire)`,
    )
  } else if (op.body) {
    lines.push(
      `      const body = await readJson<${op.body.ref}>(c, validate${op.body.ref})`,
      `      if (body instanceof Response) return body`,
    )
  }
  if (op.params.some((p) => p.in === 'query')) {
    lines.push(
      `      const query = read${pascal(op.id)}Query(c.req.query())`,
      `      if (typeof query === 'string') return jsonError(c, 400, 'invalid_input', query)`,
    )
  }
  const path = op.params.filter((p) => p.in === 'path')
  lines.push(
    `      const out = await deps.handlers.${op.id}({`,
    op.secured ? `        user,` : `        user: null,`,
    ...(op.body ? [`        body,`] : []),
    ...(op.params.some((p) => p.in === 'query') ? [`        query,`] : []),
    ...(path.length
      ? [`        params: { ${path.map((p) => `${p.name}: c.req.param('${p.name}')`).join(', ')} },`]
      : []),
    `        req: c.req.raw,`,
    `      })`,
  )
  if (op.responses.some((r) => r.status >= 400 && r.status !== 401))
    lines.push(`      if (isFail(out)) return jsonError(c, out.status, out.error, out.message)`)
  lines.push(
    op.success.status === 204
      ? `      return c.body(null, 204)`
      : `      return c.json(${toWireExpr(m, op.success.schema, 'out')}, ${op.success.status})`,
  )
  return lines
}

export const emitRoutes = (m) => {
  const mappers = usedMappers(m)
  const domain = usedDomainTypes(m)
  const anyBody = m.operations.some((o) => o.body)

  return [
    `// @generated by tools/gen from contract/openapi.yaml — DO NOT EDIT.`,
    `// Run \`pnpm gen\` after changing the contract.`,
    ``,
    `import { Hono, type Context } from 'hono'`,
    ...validateImports(m),
    `import type { ${domain.join(', ')} } from '${m.sharedPkg}/generated/contract.js'`,
    ...(mappers.length
      ? [`import { ${mappers.join(', ')} } from '${m.sharedPkg}/generated/contract.js'`]
      : []),
    ``,
    `/** Whoever the request is acting as. The contract does not model anything more. */`,
    `export type Principal = { readonly id: string }`,
    ``,
    `/** A declared non-2xx outcome. Only statuses the contract lists are constructible. */`,
    `export type Fail<S extends number> = {`,
    `  readonly __fail: true`,
    `  readonly status: S`,
    `  readonly error: string`,
    `  readonly message: string`,
    `}`,
    ``,
    `export const fail = <S extends number>(status: S, error: string, message: string): Fail<S> =>`,
    `  ({ __fail: true, status, error, message })`,
    ``,
    `const isFail = (v: unknown): v is Fail<number> =>`,
    `  typeof v === 'object' && v !== null && (v as { __fail?: unknown }).__fail === true`,
    ``,
    ...handlerTypes(m),
    `export type ContractDeps = {`,
    `  /**`,
    `   * Resolve the caller from a request, or null when there is no valid`,
    `   * session. The contract declares WHICH operations need one; how a session`,
    `   * is established is not described here.`,
    `   */`,
    `  readonly resolveSession: (req: Request) => Promise<Principal | null>`,
    `  readonly handlers: Handlers`,
    `}`,
    ``,
    `const jsonError = (c: Context, status: number, error: string, message: string) =>`,
    `  c.json({ error, message }, status as 400)`,
    ``,
    ...(anyBody
      ? [
          `const readJson = async <T>(`,
          `  c: Context,`,
          `  validate: (v: unknown) => string | null,`,
          `): Promise<T | Response> => {`,
          `  let body: unknown`,
          `  try {`,
          `    body = await c.req.json()`,
          `  } catch {`,
          `    return jsonError(c, 400, 'invalid_input', 'body must be valid JSON')`,
          `  }`,
          `  const problem = validate(body)`,
          `  if (problem) return jsonError(c, 400, 'invalid_input', problem)`,
          `  return body as T`,
          `}`,
          ``,
        ]
      : []),
    `/**`,
    ` * Every operation in the contract, in contract order. Mount at the`,
    ` * contract's server prefix:`,
    ` *   app.route('${m.basePath || '/'}', buildContractRoutes(deps))`,
    ` */`,
    `export const buildContractRoutes = (deps: ContractDeps): Hono =>`,
    `  new Hono()`,
    ...m.operations.flatMap((op) => [
      `    // ${op.method} ${m.basePath}${op.path}${op.summary ? ` — ${op.summary}` : ''}`,
      `    .${op.method.toLowerCase()}('${op.honoPath}', async (c) => {`,
      ...routeBody(m, op),
      `    })`,
    ]),
    ``,
  ].join('\n')
}
