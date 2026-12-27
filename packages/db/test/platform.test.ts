import { createHash } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext, tryStmt } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/** The platform admin's functions (known issues 13 and 41, AC-AUTH-12). Everything here is rolled back. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const migrate = new pg.Pool({ connectionString: env('DATABASE_URL_MIGRATE'), max: 1 });
const worker = new pg.Pool({ connectionString: env('DATABASE_URL_WORKER'), max: 1 });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const inFuture = "now() + interval '1 day'";

const pa: Ctx = { userId: ID.pa, role: 'platform_admin' };
const OTHERS: Record<string, Ctx> = {
  'a manager': { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' },
  'a company admin': {
    userId: ID.adminA1,
    buildingId: ID.buildingA,
    companyId: ID.companyA1,
    role: 'company_admin',
  },
  'a guard': { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' },
  'no context': {},
  // The context says platform admin but the account is not one: the functions look at the account.
  'a sandbox manager claiming the role': { userId: ID.mgrA, role: 'platform_admin' },
  'nobody claiming the role': { role: 'platform_admin' },
};

const CREATE = `SELECT platform_building_create('Harbour Estates','Pier House','Main gate',$1,'Mina',$2,${inFuture}) AS id`;
const INVITE = `SELECT platform_manager_invite($1,$2,'Mina',$3,${inFuture}) AS id`;
const LIST = 'SELECT * FROM platform_buildings()';

const create = async (c: pg.PoolClient, email = 'mina@example.com', token = 'p1') =>
  (await c.query<{ id: string }>(CREATE, [email, sha(token)])).rows[0]!.id;
const accept = async (c: pg.PoolClient, token: string) =>
  (await c.query(`SELECT accept_invitation($1,'new-hash') AS id`, [sha(token)])).rows[0].id as
    string | null;
/** The audit rows of a building, read in the same transaction as its manager. */
const auditOf = async (c: pg.PoolClient, building: string) => {
  await c.query(
    `SELECT set_config('app.role','building_manager',true), set_config('app.building_id',$1,true)`,
    [building],
  );
  const r = await c.query(
    `SELECT action, actor_kind, actor_id, building_id FROM audit_log WHERE building_id = $1 ORDER BY id`,
    [building],
  );
  return r.rows;
};

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end(), migrate.end(), worker.end()]);
});

describe('a platform admin acting on a building', () => {
  it('creates it with a gate and a manager, and the audit rows carry that building', async () => {
    await inContext(app, pa, async (c) => {
      const id = await create(c);
      const row = (await c.query(LIST)).rows.find((r) => r.building_id === id);
      expect(row).toMatchObject({
        organisation_name: 'Harbour Estates',
        building_name: 'Pier House',
        managers: [{ name: 'Mina', email: 'mina@example.com', status: 'INVITED' }],
        last_activity: null,
      });
      const support = { actor_kind: 'SUPPORT', actor_id: ID.pa, building_id: id };
      expect(await auditOf(c, id)).toEqual([
        { action: 'platform.building_created', ...support },
        { action: 'user.invited', ...support },
      ]);
      expect((await c.query('SELECT name FROM gate')).rows).toEqual([{ name: 'Main gate' }]);
      expect((await c.query('SELECT inside_total FROM building_occupancy')).rowCount).toBe(1);
      expect(await accept(c, 'p1')).not.toBeNull();
    });
  });

  it('creates nothing at all when the manager cannot be invited', async () => {
    await inContext(app, pa, async (c) => {
      const before = (await c.query(LIST)).rowCount;
      expect(await tryStmt(c, CREATE, ['mgr.a@example.com', sha('p2')])).toBe('denied');
      expect((await c.query(LIST)).rowCount).toBe(before);
    });
  });

  it('invites another manager, audited with that building', async () => {
    await inContext(app, pa, async (c) => {
      const id = await create(c);
      expect((await c.query(INVITE, [id, 'Two@example.com', sha('p3')])).rows[0].id).not.toBeNull();
      const row = (await c.query(LIST)).rows.find((r) => r.building_id === id);
      expect(row.managers.map((m: { email: string }) => m.email).sort()).toEqual([
        'mina@example.com',
        'two@example.com',
      ]);
      expect((await auditOf(c, id)).filter((r) => r.action === 'user.invited')).toHaveLength(2);
    });
  });

  it('gives a person who never accepted a new link, and the old link stops working', async () => {
    await inContext(app, pa, async (c) => {
      const id = await create(c, 'mina@example.com', 'old');
      expect((await c.query(INVITE, [id, 'mina@example.com', sha('new')])).rows[0].id).toBeTruthy();
      expect(await accept(c, 'old')).toBeNull();
      expect(await accept(c, 'new')).not.toBeNull();
      // now it is a used account: not open to another invitation, here or in another building
      expect(await tryStmt(c, INVITE, [id, 'mina@example.com', sha('again')])).toBe('denied');
    });
  });

  it('cannot take over an account invited elsewhere or in another role', async () => {
    await inContext(app, pa, async (c) => {
      await create(c, 'mina@example.com', 'first');
      const other = await create(c, 'other@example.com', 'second');
      expect(await tryStmt(c, INVITE, [other, 'mina@example.com', sha('x1')])).toBe('denied');
      expect(await tryStmt(c, INVITE, [other, 'guard.a@example.com', sha('x2')])).toBe('denied');
      expect(await tryStmt(c, INVITE, [other, 'platform@example.com', sha('x3')])).toBe('denied');
    });
  });

  it('does not see or touch sandbox buildings, and an unknown building is nothing', async () => {
    await inContext(app, pa, async (c) => {
      const ids = (await c.query(LIST)).rows.map((r) => r.building_id);
      expect(ids).not.toContain(ID.buildingA);
      expect(ids).not.toContain(ID.buildingB);
      for (const b of [ID.buildingA, '00000000-0000-4000-8000-00000000dead'])
        expect((await c.query(INVITE, [b, 'x@example.com', sha('p4')])).rows[0].id).toBeNull();
    });
  });

  it('has no way around the audited functions', async () => {
    await inContext(app, pa, async (c) => {
      const id = await create(c);
      for (const [sql, params] of [
        [`INSERT INTO organisation (name) VALUES ('x')`, []],
        [`UPDATE organisation SET name = 'x'`, []],
        [`INSERT INTO building (organisation_id, name) VALUES ($1,'x')`, [ID.orgA]],
        [`UPDATE building SET total_bays = 1 WHERE id = $1`, [id]],
        [`DELETE FROM membership WHERE building_id = $1`, [id]],
      ] as [string, unknown[]][])
        expect([0, 'denied'], sql).toContain(await tryStmt(c, sql, params));
    });
  });

  it('sees no cars, companies or staff, even with the building in the context', async () => {
    await inContext(app, { ...pa, buildingId: ID.buildingA }, async (c) => {
      for (const t of ['vehicle', 'company', 'gate_event', 'visitor_pass', 'access_request'])
        expect((await c.query(`SELECT 1 FROM ${t}`)).rowCount, t).toBe(0);
      expect((await c.query('SELECT id FROM "user"')).rows).toEqual([{ id: ID.pa }]);
      expect((await c.query('SELECT user_id FROM membership')).rows).toEqual([{ user_id: ID.pa }]);
    });
  });
});

describe('everyone else gets nothing', () => {
  for (const [who, ctx] of Object.entries(OTHERS))
    it(`${who} is refused by every platform function`, async () => {
      await inContext(app, ctx, async (c) => {
        expect(await tryStmt(c, LIST)).toBe('denied');
        expect(await tryStmt(c, CREATE, ['z@example.com', sha('z1')])).toBe('denied');
        expect(await tryStmt(c, INVITE, [ID.buildingA, 'z@example.com', sha('z2')])).toBe('denied');
        expect(await tryStmt(c, 'SELECT app_is_platform_admin()')).toBe('denied');
      });
    });

  it('a disabled platform admin is refused', async () => {
    await admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [ID.pa]);
    try {
      await inContext(app, pa, async (c) => expect(await tryStmt(c, LIST)).toBe('denied'));
    } finally {
      await admin.query(`UPDATE "user" SET status = 'ACTIVE' WHERE id = $1`, [ID.pa]);
    }
  });

  it('only the migration role can create a platform admin', async () => {
    const sql = `SELECT platform_admin_create('ops@example.com','Ops',$1,${inFuture}) AS id`;
    for (const pool of [app, worker])
      await inContext(pool, pa, async (c) =>
        expect(await tryStmt(c, sql, [sha('o1')])).toBe('denied'),
      );
    await inContext(migrate, {}, async (c) =>
      expect((await c.query(sql, [sha('o2')])).rows[0].id).not.toBeNull(),
    );
  });

  it('a platform admin who never used the link gets a new one, and nobody else becomes one', async () => {
    const make = async (email: string, token: string) =>
      (
        await migrate.query(`SELECT platform_admin_create($1,'Ops Two',$2,${inFuture}) AS id`, [
          email,
          sha(token),
        ])
      ).rows[0].id as string | null;
    const use = async (token: string) =>
      (await app.query(`SELECT accept_invitation($1,'new-hash') AS id`, [sha(token)])).rows[0]
        .id as string | null;
    try {
      const id = await make('ops@example.com', 'a1');
      await admin.query(
        `UPDATE auth_token SET expires_at = now() - interval '1 hour' WHERE user_id = $1`,
        [id],
      );
      expect(await make('Ops@Example.com', 'a2')).toBe(id);
      expect(await make('ops@example.com', 'a3')).toBe(id);
      expect(await use('a1')).toBeNull();
      expect(await use('a2')).toBeNull();
      expect(await use('a3')).toBe(id);
      // in use now: running the command again must not hand out a way in, disabled or not
      expect(await make('ops@example.com', 'a4')).toBeNull();
      await admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [id]);
      expect(await make('ops@example.com', 'a5')).toBeNull();
      const { rows } = await admin.query(
        `SELECT action FROM audit_log WHERE subject_id = $1 AND actor_kind = 'SYSTEM' ORDER BY id`,
        [id],
      );
      expect(rows.map((r) => r.action)).toEqual([
        'platform.admin_created',
        'platform.admin_link_renewed',
        'platform.admin_link_renewed',
      ]);

      // invited for something else, or for that as well: refused, and left as it was
      for (const roles of [['guard'], ['platform_admin', 'guard'], []]) {
        await admin.query(`DELETE FROM "user" WHERE email = 'inv@example.com'`);
        const u = await admin.query(
          `INSERT INTO "user" (email, display_name, status) VALUES ('inv@example.com','Inv','INVITED') RETURNING id`,
        );
        for (const role of roles)
          await admin.query(
            `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,$3::membership_role)`,
            [u.rows[0].id, role === 'guard' ? ID.buildingA : null, role],
          );
        expect(
          await make('inv@example.com', `i-${roles.length}-${roles[0]}`),
          roles.join(),
        ).toBeNull();
      }
    } finally {
      await admin.query(`DELETE FROM "user" WHERE email IN ('ops@example.com', 'inv@example.com')`);
    }
  });
});

describe('support_ro', () => {
  // The platform page reads through platform_buildings(), so the role has no job. It stays empty and cannot log in.
  it('has no login and no privilege on any table or function', async () => {
    const role = await admin.query(`SELECT rolcanlogin FROM pg_roles WHERE rolname = 'support_ro'`);
    expect(role.rows).toEqual([{ rolcanlogin: false }]);
    const { rows } = await admin.query(
      `SELECT c.relname AS name FROM pg_class c, aclexplode(c.relacl) a WHERE a.grantee = 'support_ro'::regrole
       UNION ALL
       SELECT p.proname FROM pg_proc p, aclexplode(p.proacl) a WHERE a.grantee = 'support_ro'::regrole`,
    );
    expect(rows).toEqual([]);
  });
});
