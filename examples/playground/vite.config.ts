import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const src = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url))

// Alias packages to their sources: edit any package and the playground hot-reloads.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@agx-js/core': src('core'),
      '@agx-js/protocol-agui': src('protocol-agui'),
      '@agx-js/experience': src('experience'),
      '@agx-js/react': src('react'),
      '@agx-js/vue': src('vue'),
      '@agx-js/web-components': src('web-components'),
      '@agx-js/devtools': src('devtools'),
      '@agx-js/theme/agx.css': fileURLToPath(new URL('../../packages/theme/agx.css', import.meta.url)),
    },
  },
  server: { port: 5173 },
})
