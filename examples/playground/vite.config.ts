import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const src = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url))

// Alias packages to their sources: edit any package and the playground hot-reloads.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@agx/core': src('core'),
      '@agx/protocol-agui': src('protocol-agui'),
      '@agx/experience': src('experience'),
      '@agx/react': src('react'),
      '@agx/vue': src('vue'),
      '@agx/web-components': src('web-components'),
      '@agx/devtools': src('devtools'),
      '@agx/theme/agx.css': fileURLToPath(new URL('../../packages/theme/agx.css', import.meta.url)),
    },
  },
  server: { port: 5173 },
})
