import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createDb } from '../src/index';
import { ID, buildWorld, wipeWorld } from './world';

/**
 * The tenant-scoped client (ADR-003, ADR-004), now against the real schema. Replaces the Stage 0 spike test.
 * The pool is tiny on purpose: it forces connections to be reused between contexts, which is exactly
 * where a session-level setting would leak.
 */
const env = (k: string): string => {
  const v = process.env[k];
  if (!v)
    throw new Error(`${k} is not set. Copy .env.example to .env and run npm run db:up first.`);
  return v;
};
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 1 });
const db = createDb(env('DATABASE_URL_APP'), { poolMax: 2 });
await buildWorld(admin);

const mgrA = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const mgrB = { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' };

afterAll(async () => {
  await db.disconnect();
  await wipeWorld(admin);
  await admin.end();
});

describe('tenant-scoped client', () => {
  it('returns zero rows when the context is unset or empty', async () => {
    expect(await db.forContext({}).company.findMany()).toEqual([]);
    expect(await db.forContext({ buildingId: '', role: '' }).company.findMany()).toEqual([]);
  });

  it('shows each building only its own rows', async () => {
    expect((await db.forContext(mgrA).company.findMany()).map((c) => c.name).sort()).toEqual([
      'Brightpath Labs',
      'Northwind Traders',
    ]);
    expect((await db.forContext(mgrB).company.findMany()).map((c) => c.name)).toEqual([
      'Cobalt Works',
    ]);
  });

  it('rejects writing into another building and affects nothing when updating or deleting it', async () => {
    await expect(
      db.forContext(mgrA).gate.create({ data: { building_id: ID.buildingB, name: 'sneaky' } }),
    ).rejects.toThrow();
    expect(
      (
        await db
          .forContext(mgrA)
          .company.updateMany({ where: { building_id: ID.buildingB }, data: { bay_limit: 99 } })
      ).count,
    ).toBe(0);
    expect(
      (
        await db
          .forContext(mgrA)
          .blocklist_entry.deleteMany({ where: { building_id: ID.buildingB } })
      ).count,
    ).toBe(0);
  });

  it('does not leak context between calls on a shared pool', async () => {
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const ctx = i % 3 === 0 ? mgrA : i % 3 === 1 ? mgrB : {};
        return db
          .forContext(ctx)
          .company.findMany()
          .then((rows) => ({ i, rows: rows.length }));
      }),
    );
    for (const { i, rows } of results) expect(rows).toBe(i % 3 === 0 ? 2 : i % 3 === 1 ? 1 : 0);
  });

  it('cannot select the password hash (it is not even in the typed model)', async () => {
    const user = await db.forContext(mgrA).user.findFirst({ where: { id: ID.mgrA } });
    expect(user).not.toBeNull();
    expect(user).not.toHaveProperty('password_hash');
  });
});
