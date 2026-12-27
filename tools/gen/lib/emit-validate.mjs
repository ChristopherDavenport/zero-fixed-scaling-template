// Request validation, emitted as plain TypeScript.
//
// Deliberately NOT a schema compiler. This template deploys to Cloud Run at
// min-instances=0, so anything in the request path is paid for on every cold
// start — the same reasoning that keeps OpenTelemetry behind a dynamic import.
// The constraints a contract can express are simple enough to emit directly,
// the emitted checks are readable in review, and the API keeps zero runtime
// validation dependencies. The black-box conformance runner still uses real
// JSON Schema validation, because it runs in CI where fidelity is what matters
// and the cost is nothing.

import { naming, deref, refName } from './spec.mjs'

const { camel, pascal } = naming

const lit = (v) => JSON.stringify(v)
// `at` is the caller-supplied root path, so a nested validator reports
// `body.note.title` rather than restarting the path at its own schema name.
const BT = String.fromCharCode(96)
const msg = (rel, text) => `${BT}\${at}${rel} ${text}${BT}`

// Emits statements that `return` an error message on failure, else fall through.
const checks = (m, schema, expr, label, ind) => {
  const pad = ' '.repeat(ind)
  const r = refName(schema)
  if (r)
    return [`${pad}{ const e = validate${r}(${expr}, ${BT}\${at}${label}${BT}); if (e) return e }`]

  const s = deref(m.spec, schema)
  if (!s) return []
  const out = []

  if (s.enum) {
    out.push(
      `${pad}if (!(${lit(s.enum)} as unknown[]).includes(${expr})) return ${msg(label, `must be one of: ${s.enum.join(', ')}`)}`,
    )
    return out
  }

  switch (s.type) {
    case 'object': {
      const o = `o${ind}`
      out.push(
        `${pad}if (typeof ${expr} !== 'object' || ${expr} === null || Array.isArray(${expr}))`,
        `${pad}  return ${msg(label, 'must be an object')}`,
        `${pad}const ${o} = ${expr} as Record<string, unknown>`,
      )
      const props = Object.keys(s.properties ?? {})
      if (s.additionalProperties === false && props.length) {
        out.push(
          `${pad}for (const k of Object.keys(${o}))`,
          `${pad}  if (!${lit(props)}.includes(k)) return ${BT}\${at}${label} has an unexpected property: \${k}${BT}`,
        )
      }
      const req = new Set(s.required ?? [])
      for (const p of props) {
        const child = `${o}[${lit(p)}]`
        const cl = `${label}.${p}`
        if (req.has(p)) {
          out.push(
            `${pad}if (${child} === undefined) return ${msg(cl, 'is required')}`,
            ...checks(m, s.properties[p], child, cl, ind),
          )
        } else {
          out.push(
            `${pad}if (${child} !== undefined) {`,
            ...checks(m, s.properties[p], child, cl, ind + 2),
            `${pad}}`,
          )
        }
      }
      break
    }
    case 'array': {
      // A const element narrows after a typeof check; `a[i]` with a loop index does not.
      const item = `x${ind}`
      const arr = `a${ind}`
      out.push(
        `${pad}if (!Array.isArray(${expr})) return ${msg(label, 'must be an array')}`,
        `${pad}const ${arr} = ${expr} as unknown[]`,
      )
      if (s.items)
        out.push(
          `${pad}for (const ${item} of ${arr}) {`,
          ...checks(m, s.items, item, `${label}[]`, ind + 2),
          `${pad}}`,
        )
      break
    }
    case 'string': {
      out.push(`${pad}if (typeof ${expr} !== 'string') return ${msg(label, 'must be a string')}`)
      if (s.minLength !== undefined)
        out.push(
          `${pad}if (${expr}.length < ${s.minLength}) return ${msg(label, `must be at least ${s.minLength} character${s.minLength === 1 ? '' : 's'}`)}`,
        )
      if (s.maxLength !== undefined)
        out.push(
          `${pad}if (${expr}.length > ${s.maxLength}) return ${msg(label, `must be at most ${s.maxLength} characters`)}`,
        )
      if (s.pattern)
        out.push(
          `${pad}if (!new RegExp(${lit(s.pattern)}).test(${expr})) return ${msg(label, `must match ${s.pattern}`)}`,
        )
      if (s.format === 'uuid')
        out.push(`${pad}if (!UUID_RE.test(${expr})) return ${msg(label, 'must be a uuid')}`)
      if (s.format === 'date-time')
        out.push(
          `${pad}if (Number.isNaN(Date.parse(${expr}))) return ${msg(label, 'must be an RFC 3339 date-time')}`,
        )
      break
    }
    case 'integer':
    case 'number': {
      out.push(
        `${pad}if (typeof ${expr} !== 'number' || Number.isNaN(${expr})) return ${msg(label, 'must be a number')}`,
      )
      if (s.type === 'integer')
        out.push(`${pad}if (!Number.isInteger(${expr})) return ${msg(label, 'must be an integer')}`)
      if (s.minimum !== undefined)
        out.push(`${pad}if (${expr} < ${s.minimum}) return ${msg(label, `must be >= ${s.minimum}`)}`)
      if (s.maximum !== undefined)
        out.push(`${pad}if (${expr} > ${s.maximum}) return ${msg(label, `must be <= ${s.maximum}`)}`)
      break
    }
    case 'boolean':
      out.push(`${pad}if (typeof ${expr} !== 'boolean') return ${msg(label, 'must be a boolean')}`)
      break
    default:
      break
  }
  return out
}

// Every request-body schema, transitively.
const needed = (m) => {
  const want = new Set()
  const visit = (name) => {
    if (want.has(name)) return
    want.add(name)
    const s = deref(m.spec, m.schemas[name])
    const walk = (n) => {
      const r = refName(n)
      if (r) return visit(r)
      const d = deref(m.spec, n)
      if (!d) return
      if (d.type === 'array') walk(d.items)
      if (d.type === 'object') Object.values(d.properties ?? {}).forEach(walk)
    }
    Object.values(s?.properties ?? {}).forEach(walk)
  }
  for (const op of m.operations) if (op.body?.ref) visit(op.body.ref)
  return [...want]
}

// Query strings arrive as strings. Coerce to the declared type, apply the
// declared default, then run the same checks.
const queryReader = (m, op) => {
  const q = op.params.filter((p) => p.in === 'query')
  if (!q.length) return null
  const N = pascal(op.id)
  const lines = [
    `export type ${N}Query = {`,
    ...q.map((p) => `  readonly ${p.name}${p.required ? '' : '?'}: ${p.ts}`),
    `}`,
    ``,
    `/** Coerces and validates the query string. Returns the parsed value, or an error message. */`,
    `export const read${N}Query = (raw: Record<string, string>): ${N}Query | string => {`,
    `  const at = 'query'`,
  ]
  const fields = []
  for (const p of q) {
    const s = p.schema
    const v = camel(p.name)
    const numeric = s.type === 'integer' || s.type === 'number'
    const decl = numeric ? 'number' : s.type === 'boolean' ? 'boolean' : 'string'
    lines.push(`  const ${v}Raw = raw[${lit(p.name)}]`)
    if (p.required)
      lines.push(`  if (${v}Raw === undefined) return \`\${at}.${p.name} is required\``)
    lines.push(
      s.default !== undefined
        ? `  let ${v}: ${decl} = ${lit(s.default)}`
        : p.required
          ? `  let ${v}: ${decl}`
          : `  let ${v}: ${decl} | undefined`,
    )
    const ind = p.required ? 2 : 4
    const pad = ' '.repeat(ind)
    if (!p.required) lines.push(`  if (${v}Raw !== undefined) {`)
    if (numeric) {
      lines.push(
        `${pad}const n = Number(${v}Raw)`,
        `${pad}if (Number.isNaN(n)) return \`\${at}.${p.name} must be a number\``,
        ...checks(m, s, 'n', `.${p.name}`, ind).filter(
          (l) => !l.includes("typeof n !== 'number'"),
        ),
        `${pad}${v} = n`,
      )
    } else if (s.type === 'boolean') {
      lines.push(
        `${pad}if (${v}Raw !== 'true' && ${v}Raw !== 'false') return ${lit(`${p.name} must be true or false`)}`,
        `${pad}${v} = ${v}Raw === 'true'`,
      )
    } else {
      lines.push(...checks(m, s, `${v}Raw`, `.${p.name}`, ind), `${pad}${v} = ${v}Raw`)
    }
    if (!p.required) lines.push(`  }`)
    fields.push(v === p.name ? v : `${p.name}: ${v}`)
  }
  lines.push(`  return { ${fields.join(', ')} } as ${N}Query`, `}`)
  return lines.join('\n')
}

export const emitValidate = (m) => {
  const names = needed(m)
  const usesUuid =
    names.some((n) => JSON.stringify(deref(m.spec, m.schemas[n])).includes('"uuid"')) ||
    m.operations.some((o) => o.params.some((p) => p.schema?.format === 'uuid'))

  const out = [
    `// @generated by tools/gen from contract/openapi.yaml — DO NOT EDIT.`,
    `//`,
    `// Plain-TypeScript request validation: no schema compiler, no runtime`,
    `// dependency, nothing to pay for on a cold start. Each function returns an`,
    `// error message, or null when the value satisfies the contract.`,
    ``,
  ]
  if (usesUuid)
    out.push(`const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`, ``)

  for (const n of names)
    out.push(
      `export const validate${n} = (v: unknown, at = 'body'): string | null => {`,
      ...checks(m, m.schemas[n], 'v', '', 2),
      `  return null`,
      `}`,
      ``,
    )

  for (const op of m.operations) {
    const q = queryReader(m, op)
    if (q) out.push(q, ``)
  }
  return out.join('\n')
}
