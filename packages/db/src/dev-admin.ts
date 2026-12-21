import pg from 'pg';

/**
 * Development tooling only (never imported by the web app): makes sure a separate database exists for the test
 * suite, so tests never touch the data a developer is looking at. It repeats the role grants that
 * db/init/01-roles.sql gives the main database, and is safe to run again.
 */
export async function ensureTestDatabase(adminUrl: string, name: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('unsafe database name');
  const root = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    const { rowCount } = await root.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) await root.query(`CREATE DATABASE ${name}`);
  } finally {
    await root.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    await db.query(
      `GRANT CONNECT ON DATABASE ${name} TO app_migrate, app_rw, app_worker, audit_retention`,
    );
    await db.query('ALTER SCHEMA public OWNER TO app_migrate');
    await db.query(
      'GRANT USAGE ON SCHEMA public TO app_rw, app_worker, app_definer, audit_retention',
    );
    await db.query(
      'ALTER DEFAULT PRIVILEGES FOR ROLE app_migrate IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC',
    );
  } finally {
    await db.end();
  }
}
