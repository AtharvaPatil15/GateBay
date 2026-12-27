import { defineConfig } from 'vitest/config';

// Local runs read .env (git-ignored). CI sets the same variables directly.
try {
  process.loadEnvFile('.env');
} catch {
  /* no .env file: rely on the real environment */
}

// Tests run against their own database (gatebay_test, or TEST_DB_NAME), created by `npm run pretest`, so they never touch dev data.
for (const key of Object.keys(process.env)) {
  const v = process.env[key];
  if (key.startsWith('DATABASE_URL_') && v)
    process.env[key] = v.replace(
      /\/gatebay(\?|$)/,
      `/${process.env.TEST_DB_NAME ?? 'gatebay_test'}$1`,
    );
}

export default defineConfig({
  // Next compiles the screens itself and leaves JSX alone in tsconfig; a test that opens one needs it compiled here.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['{apps,packages,services}/**/*.test.ts', 'tools/**/*.test.ts'],
    environment: 'node',
    // The database tests share one fixture world, so test files run one after another.
    fileParallelism: false,
    testTimeout: 20000,
    // Run with `npm run test:coverage`. Every source file counts, tested or not. Screens (.tsx) are left out: the browser
    // tests cover them, and this tool cannot see that.
    coverage: {
      provider: 'v8',
      include: ['{apps,packages}/*/src/**/*.ts'],
      // Browser-only parts of the guard screen (fetch, canvas, React state). Like the .tsx screens, the browser tests
      // cover them, not this suite.
      exclude: ['apps/web/src/app/gate/api.ts', 'apps/web/src/app/gate/useOpenRequest.ts'],
      reporter: ['text-summary', 'json-summary', 'html'],
      thresholds: {
        // Just below what was measured, so coverage cannot slide. Raise them when it grows.
        statements: 71,
        branches: 69,
        functions: 71,
        lines: 74,
        // The decision engine must keep every branch covered (doc 07 section 3).
        'packages/decision/src/**/*.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
  },
});
