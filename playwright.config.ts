import { defineConfig } from '@playwright/test'

const configuredLiveTimeout = Number(process.env.DA_LIVE_WEB_PLAYWRIGHT_TIMEOUT_MS)
const timeout = Number.isSafeInteger(configuredLiveTimeout) && configuredLiveTimeout > 0
  ? configuredLiveTimeout
  : 90_000
const channel = process.env.DA_LIVE_WEB_CHANNEL === 'chrome' || process.env.DA_LIVE_WEB_CHANNEL === 'msedge'
  ? process.env.DA_LIVE_WEB_CHANNEL
  : undefined

export default defineConfig({
  testDir: './tests/live',
  testMatch: 'web-real.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout,
  reporter: 'line',
  outputDir: 'try/live-artifacts/test-results',
  use: {
    headless: true,
    channel,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
})
