import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/** AC-PPL-7: change_membership, called as the web role. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const mgrA: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const mgrB: Ctx = { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' };

type Side = [role: string, company: string | null];
const GUARD: Side = ['guard', null];
const ADMIN1: Side = ['company_admin', ID.companyA1];
const ADMIN2: Side = ['company_admin', ID.companyA2];

/** The answer, or the SQLSTATE when the database refused. */
async function change(c: pg.PoolClient, user: string, from: Side, to: Side): Promise<string> {
  await c.query('SAVEPOINT s');
  try {
    const r = await c.query(`SELECT change_membership($1,$2,$3,$4,$5) AS r`, [
      user,
      ...from,
      ...to,
    ]);
    return r.rows[0].r as string;
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT s');
    return (e as { code: string }).code;
  }
}

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end()]);
});

describe('a manager changes a person in their own building', () => {
  it('guard to company admin and back, leaving one audit row each with who, whom and what', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(await change(c, ID.guardA, GUARD, ADMIN2)).toBe('changed');
      expect(await change(c, ID.guardA, ADMIN2, GUARD)).toBe('changed');
      const { rows } = await c.query(
        `SELECT building_id, actor_kind, actor_id, subject_id, detail FROM audit_log
          WHERE action = 'membership.changed' AND at = now() ORDER BY id`,
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        building_id: ID.buildingA,
        actor_kind: 'USER',
        actor_id: ID.mgrA,
        subject_id: ID.guardA,
        detail: { role_from: 'guard', role_to: 'company_admin', company_to: ID.companyA2 },
      });
    });
  });

  it('refuses a role that is not theirs to give, and shapes that make no sense', async () => {
    await inContext(app, mgrA, async (c) => {
      for (const role of ['building_manager', 'platform_admin'])
        expect(await change(c, ID.guardA, GUARD, [role, null])).toBe('42501');
      expect(await change(c, ID.guardA, GUARD, ['company_admin', null])).toBe('23514');
      expect(await change(c, ID.adminA1, ADMIN1, ['guard', ID.companyA1])).toBe('23514');
      // a company of another building
      expect(await change(c, ID.adminA1, ADMIN1, ['company_admin', ID.companyB1])).toBe('23503');
    });
  });

  it('answers stale when the person is no longer what the manager saw, and changes nothing', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(await change(c, ID.adminA1, ADMIN2, GUARD)).toBe('stale');
      expect(await change(c, ID.adminA1, GUARD, ADMIN2)).toBe('stale');
      expect(await change(c, ID.adminA1, ADMIN1, ADMIN1)).toBe('unchanged');
      const { rows } = await c.query(`SELECT role, company_id FROM membership WHERE user_id = $1`, [
        ID.adminA1,
      ]);
      expect(rows).toEqual([{ role: 'company_admin', company_id: ID.companyA1 }]);
    });
  });
});

describe('who may not', () => {
  it('not yourself and not another building manager', async () => {
    await admin.query(
      `INSERT INTO "user" (id, email, display_name, status) VALUES ($1,'mgr.a.two@example.com','Two','ACTIVE')`,
      ['00000000-0000-4000-8000-000000000991'],
    );
    await admin.query(
      `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'building_manager')`,
      ['00000000-0000-4000-8000-000000000991', ID.buildingA],
    );
    await inContext(app, mgrA, async (c) => {
      for (const who of [ID.mgrA, '00000000-0000-4000-8000-000000000991'])
        expect(await change(c, who, ['building_manager', null], GUARD)).toBe('42501');
    });
  });

  it('not a person of another building, nor one who also belongs to another building', async () => {
    await inContext(app, mgrB, async (c) => {
      expect(await change(c, ID.guardA, GUARD, ['company_admin', ID.companyB1])).toBe('42501');
    });
    await admin.query(
      `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard')`,
      [ID.guardA, ID.buildingB],
    );
    try {
      await inContext(app, mgrA, async (c) => {
        expect(await change(c, ID.guardA, GUARD, ADMIN1)).toBe('42501');
      });
    } finally {
      await admin.query(`DELETE FROM membership WHERE user_id = $1 AND building_id = $2`, [
        ID.guardA,
        ID.buildingB,
      ]);
    }
  });

  it('not a guard, a company admin, a platform admin, or a call with no context', async () => {
    for (const ctx of [
      { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' },
      {
        userId: ID.adminA1,
        buildingId: ID.buildingA,
        companyId: ID.companyA1,
        role: 'company_admin',
      },
      { userId: ID.pa, role: 'platform_admin' },
      {},
    ])
      await inContext(app, ctx, async (c) => {
        expect(await change(c, ID.adminA2, ADMIN2, ADMIN1)).toBe('42501');
      });
  });
});
