import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@agx/core': pkg('core'),
      '@agx/protocol-agui': pkg('protocol-agui'),
      '@agx/experience': pkg('experience'),
      '@agx/react': pkg('react'),
      '@agx/vue': pkg('vue'),
      '@agx/web-components': pkg('web-components'),
      '@agx/devtools': pkg('devtools'),
      '@agx/theme': pkg('theme'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
