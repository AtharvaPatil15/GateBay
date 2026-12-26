// Container health checks. `web`: the health page answers and reaches the database. `worker`: it beat recently.
// Operator script, not application code: it has no tenant and needs the bare client.
// eslint-disable-next-line no-restricted-imports
import pg from 'pg';

const what = process.argv[2];
try {
  if (what === 'web') {
    const r = await fetch('http://127.0.0.1:3000/api/health', {
      signal: AbortSignal.timeout(4000),
    });
    process.exit(r.ok && (await r.json()).database === 'ok' ? 0 : 1);
  }
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL_WORKER });
  await client.connect();
  const r = await client.query(
    "SELECT beat_at > now() - interval '3 minutes' AS fresh FROM worker_heartbeat WHERE id = 1",
  );
  await client.end();
  process.exit(r.rows[0]?.fresh ? 0 : 1);
} catch {
  process.exit(1);
}
