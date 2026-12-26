import { defineConfig } from '@playwright/test';

// End-to-end tests drive the real app on the local development database (`npm run dev` starts it).
try {
  process.loadEnvFile('.env');
} catch {
  /* CI sets the variables directly */
}

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    trace: 'retain-on-failure',
  },
  webServer: {
    // In CI the database is a service container that the workflow has already migrated and seeded, and the app runs
    // as a production build: a dev server compiles each page on first visit, which is too slow on a shared runner.
    command: process.env.CI
      ? 'npm run build --workspace apps/web && npm run start --workspace apps/web'
      : 'npm run dev',
    url: `${baseURL}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: process.env.CI ? 420_000 : 180_000,
  },
});
