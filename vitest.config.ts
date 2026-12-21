import { defineConfig } from 'vitest/config';

// Local runs read .env (git-ignored). CI sets the same variables directly.
try {
  process.loadEnvFile('.env');
} catch {
  /* no .env file: rely on the real environment */
}

export default defineConfig({
  test: {
    include: ['{apps,packages,services}/**/*.test.ts', 'tools/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
  },
});
