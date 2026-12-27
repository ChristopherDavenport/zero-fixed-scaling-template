#!/usr/bin/env node
// Copy openish's standalone bundle into apps/web/public/ so the docs page can
// load it from the same origin.
//
// Vendoring rather than linking a CDN is deliberate: an external host is one
// more dependency that can be down or blocked by a CSP, and Cloud Run serving
// one more static file costs nothing. The file is gitignored — it is a build
// artifact of a dependency, like anything else in dist/.
//
// openish is not on npm yet. Until it is, point OPENISH_DIST at a local build:
//   OPENISH_DIST=~/coding/openish/packages/elements/dist/standalone.js pnpm docs:vendor
// Once published, `pnpm add -D @openish/elements` and this finds it by itself.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'apps/web/public/openish.js')

const candidates = [
  process.env.OPENISH_DIST,
  join(ROOT, 'node_modules/@openish/elements/dist/standalone.js'),
  join(ROOT, 'apps/web/node_modules/@openish/elements/dist/standalone.js'),
].filter(Boolean).map((p) => resolve(p))

const found = candidates.find((p) => existsSync(p))

mkdirSync(dirname(OUT), { recursive: true })

if (found) {
  copyFileSync(found, OUT)
  const kb = Math.round(statSync(OUT).size / 1024)
  console.log(`[docs] vendored openish from ${found} (${kb} KB)`)
  process.exit(0)
}

// A bundle vendored earlier is better than a placeholder. `pnpm build` runs this
// without OPENISH_DIST, and so does the image build on a copied working tree.
const PLACEHOLDER = '// Placeholder written by tools/vendor-openish.mjs'
if (existsSync(OUT) && !readFileSync(OUT, 'utf8').startsWith(PLACEHOLDER)) {
  console.log('[docs] keeping the openish bundle already in apps/web/public/')
  process.exit(0)
}

// Not installed. The build must not fail over a docs page, but the page must
// say plainly why it is empty rather than rendering nothing at all.
console.warn('[docs] @openish/elements not found — writing a placeholder for /openish.js')
console.warn('[docs] tried:')
for (const c of candidates) console.warn(`[docs]   ${c}`)
console.warn('[docs] set OPENISH_DIST to a local build, or install @openish/elements once published')

writeFileSync(
  OUT,
  `${PLACEHOLDER} because @openish/elements
// was not installed at build time. Run \`pnpm docs:vendor\` with OPENISH_DIST set,
// or install the package, then rebuild.
customElements.define(
  'openish-api-reference',
  class extends HTMLElement {
    connectedCallback() {
      const url = this.getAttribute('url') ?? '/openapi.json'
      this.innerHTML =
        '<div style="padding:2rem;max-width:42rem;font:1rem/1.6 system-ui,sans-serif">' +
        '<h1 style="font-size:1.25rem">API reference unavailable</h1>' +
        '<p>The openish renderer was not bundled into this build. ' +
        'Run <code>pnpm docs:vendor</code> and rebuild.</p>' +
        '<p>The document itself is served at <a href="' + url + '">' + url + '</a>.</p>' +
        '</div>'
    }
  },
)
`,
)
