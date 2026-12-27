// Load contract/openapi.yaml, resolve local $refs, lint it, and reduce it to a
// normalized model the emitters consume.
//
// The model describes the WIRE only: operations, their inputs, their declared
// responses, and whether they require a session. There is deliberately no
// notion of a table, a column, or a query here — storage is not this
// document's concern, and a model that knew about it would leak that coupling
// into every emitter downstream.

import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

const camel = (s) =>
  s.replace(/[-_](.)/g, (_, c) => c.toUpperCase()).replace(/^(.)/, (_, c) => c.toLowerCase())
const pascal = (s) => camel(s).replace(/^(.)/, (_, c) => c.toUpperCase())

export const naming = { camel, pascal }

// ── $ref ────────────────────────────────────────────────────────────────────
// Local refs only. A remote $ref would mean the law lives somewhere else.
export const resolveRef = (spec, ref) => {
  if (!ref.startsWith('#/')) throw new Error(`only local $refs are allowed: ${ref}`)
  const node = ref
    .slice(2)
    .split('/')
    .reduce((acc, k) => acc?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], spec)
  if (node === undefined) throw new Error(`unresolvable $ref: ${ref}`)
  return node
}

export const deref = (spec, node) => (node?.$ref ? deref(spec, resolveRef(spec, node.$ref)) : node)

export const refName = (node) =>
  node?.$ref?.startsWith('#/components/schemas/')
    ? node.$ref.slice('#/components/schemas/'.length)
    : null

// ── type mapping ────────────────────────────────────────────────────────────
const isDateTime = (s) => s?.type === 'string' && s?.format === 'date-time'

// `wire` prints what crosses the network (date-time is an ISO string).
// Domain prints what code holds once parsed (date-time is a Date).
export const tsType = (spec, schema, { wire }) => {
  const name = refName(schema)
  if (name) return wire ? `Wire${name}` : name
  const s = deref(spec, schema)
  if (!s) return 'unknown'
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ')
  if (s.type === 'array') return `ReadonlyArray<${tsType(spec, s.items, { wire })}>`
  if (s.type === 'object') {
    const req = new Set(s.required ?? [])
    const props = Object.entries(s.properties ?? {}).map(
      ([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${tsType(spec, v, { wire })}`,
    )
    return `{ ${props.join('; ')} }`
  }
  if (isDateTime(s)) return wire ? 'string' : 'Date'
  if (s.type === 'integer' || s.type === 'number') return 'number'
  if (s.type === 'boolean') return 'boolean'
  if (s.type === 'string') return 'string'
  return 'unknown'
}

// ── operations ──────────────────────────────────────────────────────────────

// Hono wants `:id`; OpenAPI writes `{id}`.
const honoPath = (p) => p.replace(/\{(\w+)\}/g, ':$1')

// Static segments must be registered before templated ones, or `/notes/search`
// is swallowed by `/notes/:id`.
const pathRank = (p) => p.split('/').filter(Boolean).length * 10 + (p.includes('{') ? 1 : 0)

// Standard OpenAPI: operation-level `security` overrides the root default, and
// an empty array means "no auth required".
const requiresSession = (spec, op) => {
  const eff = op.security ?? spec.security ?? []
  return Array.isArray(eff) && eff.length > 0
}

const buildOperation = (spec, path, method, op, pathLevelParams) => {
  const bodyRef = op.requestBody?.content?.['application/json']?.schema
  const responses = Object.entries(op.responses ?? {}).map(([status, raw]) => {
    const r = deref(spec, raw)
    const schema = r.content?.['application/json']?.schema
    const inner = schema ? deref(spec, schema) : null
    return {
      status: Number(status),
      description: r.description ?? '',
      schema: schema ?? null,
      itemRef: inner?.type === 'array' ? refName(inner.items) : null,
      ref: refName(schema),
      tsWire: schema ? tsType(spec, schema, { wire: true }) : 'void',
      tsDomain: schema ? tsType(spec, schema, { wire: false }) : 'void',
    }
  })
  return {
    id: op.operationId,
    method: method.toUpperCase(),
    path,
    honoPath: honoPath(path),
    rank: pathRank(path),
    summary: op.summary ?? '',
    secured: requiresSession(spec, op),
    params: [...(pathLevelParams ?? []), ...(op.parameters ?? [])].map((raw) => {
      const prm = deref(spec, raw)
      return {
        name: prm.name,
        in: prm.in,
        required: prm.required === true || prm.in === 'path',
        schema: deref(spec, prm.schema),
        ts: tsType(spec, prm.schema, { wire: true }),
      }
    }),
    body: bodyRef ? { ref: refName(bodyRef), required: op.requestBody.required === true } : null,
    responses: responses.sort((a, b) => a.status - b.status),
    success: responses.filter((r) => r.status < 300).sort((a, b) => a.status - b.status)[0] ?? null,
  }
}

// ── lint ────────────────────────────────────────────────────────────────────
// Every rule below exists because its absence produces a document that looks
// like a contract and does not function as one. None of them are about storage.
export const lint = (spec) => {
  const errs = []
  const push = (where, msg) => errs.push(`${where}: ${msg}`)
  const schemas = spec.components?.schemas ?? {}
  const seenOpIds = new Set()

  if (!spec['x-contract']) push('x-contract', 'missing')
  if (!spec.info?.version) push('info.version', 'required for breaking-change detection')

  const declaredSchemes = Object.keys(spec.components?.securitySchemes ?? {})
  for (const req of spec.security ?? [])
    for (const name of Object.keys(req))
      if (!declaredSchemes.includes(name))
        push('security', `'${name}' is not declared in components.securitySchemes`)

  for (const [name, raw] of Object.entries(schemas)) {
    const s = deref(spec, raw)
    if (s.type === 'object' && s.additionalProperties !== false)
      push(`components.schemas.${name}`, 'object schemas must set additionalProperties: false')

    // An input schema must never be able to write a server-supplied property.
    const from = s['x-derived-from']
    if (from) {
      const parent = deref(spec, schemas[from])
      if (!parent) push(`components.schemas.${name}.x-derived-from`, `unknown schema '${from}'`)
      else
        for (const k of Object.keys(s.properties ?? {})) {
          const pf = parent.properties?.[k]
          if (!pf) push(`components.schemas.${name}`, `'${k}' is not a property of ${from}`)
          else if (deref(spec, pf).readOnly === true)
            push(
              `components.schemas.${name}`,
              `'${k}' is readOnly on ${from} and must not be client-writable`,
            )
        }
    }
  }

  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, op] of Object.entries(item)) {
      if (method === 'parameters') continue
      const where = `paths.${path}.${method}`
      if (!op.operationId) { push(where, 'operationId is required'); continue }
      if (seenOpIds.has(op.operationId)) push(where, `duplicate operationId '${op.operationId}'`)
      seenOpIds.add(op.operationId)

      if (requiresSession(spec, op) && !op.responses?.['401'])
        push(where, 'operations requiring a session must declare a 401 response')

      for (const req of op.security ?? [])
        for (const name of Object.keys(req))
          if (!declaredSchemes.includes(name))
            push(`${where}.security`, `'${name}' is not declared in components.securitySchemes`)

      const statuses = Object.keys(op.responses ?? {})
      if (statuses.length === 0) push(where, 'at least one response is required')
      if (!statuses.some((s) => Number(s) < 300)) push(where, 'no success response declared')

      for (const [status, raw] of Object.entries(op.responses ?? {})) {
        const r = deref(spec, raw)
        if (!r.description) push(`${where}.responses.${status}`, 'description is required')
        const schema = r.content?.['application/json']?.schema
        if (Number(status) !== 204 && !schema)
          push(`${where}.responses.${status}`, 'must declare an application/json schema')
        if (schema && !refName(schema) && deref(spec, schema)?.type !== 'array')
          push(`${where}.responses.${status}`, 'must $ref a named schema (no anonymous response objects)')
        if (Number(status) >= 400 && refName(schema) !== 'ApiError')
          push(`${where}.responses.${status}`, 'error responses must use the ApiError schema')
      }

      const body = op.requestBody?.content?.['application/json']?.schema
      if (body && !refName(body))
        push(`${where}.requestBody`, 'must $ref a named schema')
    }
  }
  return errs
}

export const load = (file) => {
  const source = readFileSync(file, 'utf8')
  const spec = parse(source)
  const errs = lint(spec)
  if (errs.length) {
    const e = new Error(`contract lint failed (${errs.length}):\n  - ${errs.join('\n  - ')}`)
    e.lintErrors = errs
    throw e
  }
  if (spec['x-contract']?.finalized !== true)
    throw new Error('x-contract.finalized is not true — the contract is still a draft, refusing to generate')

  const operations = Object.entries(spec.paths ?? {})
    .flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([m]) => m !== 'parameters')
        .map(([m, op]) => buildOperation(spec, path, m, op, item.parameters)),
    )
    .sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path))

  return {
    source,
    spec,
    service: spec['x-contract'].service,
    basePath: (spec.servers?.[0]?.url ?? '').replace(/\/$/, ''),
    schemas: spec.components?.schemas ?? {},
    operations,
  }
}
