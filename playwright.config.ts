import { defineConfig } from '@playwright/test';

// End-to-end tests drive the real app on the local development database (`npm run dev` starts it).
try {
  process.loadEnvFile('.env');
} catch {
  /* CI sets the variables directly */
}

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3000',
    viewport: { width: 390, height: 844 },
    trace: 'retain-on-failure',
  },
  webServer: {
    // In CI the database is a service container that the workflow has already migrated and seeded.
    command: process.env.CI ? 'npm run dev --workspace apps/web' : 'npm run dev',
    url: 'http://127.0.0.1:3000/login',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
