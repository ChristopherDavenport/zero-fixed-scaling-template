import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

// In production the api serves /docs from docs.html (see apps/api/src/static.ts).
// Vite's dev server would only answer /docs.html, so this makes the two agree.
const docsPath = (): Plugin => ({
  name: 'docs-path',
  configureServer: (server) => {
    server.middlewares.use((req, _res, next) => {
      if (req.url === '/docs' || req.url === '/docs/') req.url = '/docs.html'
      next()
    })
  },
})

export default defineConfig({
  plugins: [docsPath()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    rollupOptions: {
      // Two entries. The reference page is deliberately not part of the app
      // bundle — the application never pays for the renderer.
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        docs: resolve(import.meta.dirname, 'docs.html'),
      },
    },
  },
})
