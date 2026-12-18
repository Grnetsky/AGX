import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@agx-js/core': pkg('core'),
      '@agx-js/protocol-agui': pkg('protocol-agui'),
      '@agx-js/experience': pkg('experience'),
      '@agx-js/react': pkg('react'),
      '@agx-js/vue': pkg('vue'),
      '@agx-js/web-components': pkg('web-components'),
      '@agx-js/devtools': pkg('devtools'),
      '@agx-js/theme': pkg('theme'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
