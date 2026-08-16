import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/**/*.spec.ts', 'tests/**/*.spec.ts'],
    exclude: ['tests/live/**'],
    environment: 'node',
  },
})
