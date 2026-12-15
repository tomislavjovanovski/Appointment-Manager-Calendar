import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'calendar.benchmark.ts',
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  reporter: 'line',
  use: {
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    timezoneId: 'UTC',
    locale: 'en-US',
    serviceWorkers: 'block',
    actionTimeout: 30_000,
  },
});
