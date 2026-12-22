import { defineConfig } from 'vitest/config';

// Local runs read .env (git-ignored). CI sets the same variables directly.
try {
  process.loadEnvFile('.env');
} catch {
  /* no .env file: rely on the real environment */
}

// Tests run against their own database (gatebay_test), created by `npm run pretest`, so they never touch dev data.
for (const key of Object.keys(process.env)) {
  const v = process.env[key];
  if (key.startsWith('DATABASE_URL_') && v)
    process.env[key] = v.replace(/\/gatebay(\?|$)/, '/gatebay_test$1');
}

export default defineConfig({
  test: {
    include: ['{apps,packages,services}/**/*.test.ts', 'tools/**/*.test.ts'],
    environment: 'node',
    // The database tests share one fixture world, so test files run one after another.
    fileParallelism: false,
    testTimeout: 20000,
    // The decision engine must keep every branch covered (doc 07 section 3). Run with `npm run test:coverage`.
    coverage: {
      provider: 'v8',
      include: ['packages/decision/src/**/*.ts'],
      thresholds: { branches: 100, lines: 100, functions: 100, statements: 100 },
    },
  },
});
