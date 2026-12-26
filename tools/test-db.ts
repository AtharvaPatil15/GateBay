import { spawnSync } from 'node:child_process';
import { ensureTestDatabase } from '../packages/db/src/dev-admin';

/**
 * Creates and migrates the separate test database the test suite runs against. TEST_DB_NAME gives each checkout its own,
 * so two of them can run the suite at the same time.
 */
export const TEST_DB = process.env.TEST_DB_NAME ?? 'gatebay_test';
export const toTestUrl = (url: string): string => url.replace(/\/gatebay(\?|$)/, `/${TEST_DB}$1`);

const admin = process.env.DATABASE_URL_ADMIN;
const migrate = process.env.DATABASE_URL_MIGRATE;
if (!admin || !migrate)
  throw new Error(
    'DATABASE_URL_ADMIN and DATABASE_URL_MIGRATE must be set (copy .env.example to .env)',
  );
await ensureTestDatabase(admin, TEST_DB);
const r = spawnSync(
  process.execPath,
  ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'db/prisma.config.ts'],
  {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL_MIGRATE: toTestUrl(migrate) },
  },
);
if (r.status !== 0) process.exit(r.status ?? 1);
