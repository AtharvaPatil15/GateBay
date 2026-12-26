// Creates the database roles and grants for production from the ONE source of truth, db/init/01-roles.sql, then
// replaces the development passwords with the ones from the environment. Safe to run again.
// Everything happens in one transaction, so the development password in the file is never visible to anyone.
import { readFileSync } from 'node:fs';
// Operator script, not application code: it has no tenant and needs the bare client.
// eslint-disable-next-line no-restricted-imports
import pg from 'pg';

// Every role in the file that can log in needs an entry here. A new one without an entry stops the run.
const PASSWORD_ENV = {
  app_migrate: 'DB_MIGRATE_PASSWORD',
  app_rw: 'DB_APP_PASSWORD',
  app_worker: 'DB_WORKER_PASSWORD',
  audit_retention: 'DB_AUDIT_PASSWORD',
};
const KNOWN = /^(CREATE ROLE|GRANT|ALTER SCHEMA|ALTER DEFAULT PRIVILEGES)\b/i;

const fail = (m) => {
  console.error(`setup-db: ${m}`);
  process.exit(1);
};
for (const name of Object.values(PASSWORD_ENV))
  if (!/^[A-Za-z0-9_-]{24,}$/.test(process.env[name] ?? ''))
    fail(`${name} must be 24 or more letters, digits, - or _ (it goes into a connection address)`);
if (!process.env.DATABASE_URL_ADMIN) fail('DATABASE_URL_ADMIN is not set');

const statements = readFileSync(new URL('../../db/init/01-roles.sql', import.meta.url), 'utf8')
  .replace(/--.*$/gm, '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

const client = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
await client.connect();
try {
  await client.query('BEGIN');
  const logins = [];
  for (let sql of statements) {
    if (!KNOWN.test(sql))
      fail(`01-roles.sql has a statement this script does not know: ${sql.slice(0, 40)}`);
    const role = /^CREATE ROLE\s+([a-z_]+)\s+(.*)$/is.exec(sql);
    if (role) {
      const [, name, options] = role;
      if (/(^|\s)LOGIN\b/i.test(options)) logins.push(name);
      const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
      if (found.rowCount) sql = sql.replace(/^CREATE/i, 'ALTER'); // same options, applied to the existing role
    }
    await client.query(sql);
  }
  for (const name of logins) {
    const env = PASSWORD_ENV[name];
    if (!env) fail(`role ${name} can log in but has no password variable in setup-db.mjs`);
    const q = await client.query(
      'SELECT format($f$ALTER ROLE %I PASSWORD %L$f$, $1::text, $2::text) AS sql',
      [name, process.env[env]],
    );
    await client.query(q.rows[0].sql);
  }
  await client.query('COMMIT');
  console.log(`setup-db: roles and grants are in place (${logins.length} login roles)`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => undefined);
  fail(e.message);
} finally {
  await client.end();
}
