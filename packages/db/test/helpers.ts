import type pg from 'pg';

export const env = (k: string): string => {
  const v = process.env[k];
  if (!v)
    throw new Error(`${k} is not set. Copy .env.example to .env and run npm run db:up first.`);
  return v;
};

export interface Ctx {
  userId?: string;
  buildingId?: string;
  companyId?: string;
  role?: string;
}

/** Runs fn inside a transaction as the given pool with the request context set. Always rolled back. */
export async function inContext<T>(
  pool: pg.Pool,
  ctx: Ctx,
  fn: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
              set_config('app.company_id',$3,true), set_config('app.role',$4,true)`,
      [ctx.userId ?? '', ctx.buildingId ?? '', ctx.companyId ?? '', ctx.role ?? ''],
    );
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

/** Runs one statement inside a savepoint; resolves to the row count, or 'denied' if the database refused it. */
export async function tryStmt(
  c: pg.PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<number | 'denied'> {
  await c.query('SAVEPOINT t');
  try {
    const r = await c.query(sql, params);
    await c.query('RELEASE SAVEPOINT t');
    return r.rowCount ?? 0;
  } catch {
    await c.query('ROLLBACK TO SAVEPOINT t');
    return 'denied';
  }
}
