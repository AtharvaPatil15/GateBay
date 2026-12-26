import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/**
 * Tenant isolation matrix (doc 03 section 3.6, doc 07). For every table and every request context it asserts
 * exactly which fixture rows are visible, then tries to write across the boundary and expects failure.
 * Expectations are written by hand as data, so a policy change that widens access fails a test.
 */
const env = (k: string): string => {
  const v = process.env[k];
  if (!v)
    throw new Error(`${k} is not set. Copy .env.example to .env and run npm run db:up first.`);
  return v;
};

interface Ctx {
  userId?: string;
  buildingId?: string;
  companyId?: string;
  role?: string;
}

const CONTEXTS: Record<string, Ctx> = {
  mgrA: { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' },
  guardA: { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' },
  adminA1: {
    userId: ID.adminA1,
    buildingId: ID.buildingA,
    companyId: ID.companyA1,
    role: 'company_admin',
  },
  adminA2: {
    userId: ID.adminA2,
    buildingId: ID.buildingA,
    companyId: ID.companyA2,
    role: 'company_admin',
  },
  mgrB: { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' },
  pa: { userId: ID.pa, role: 'platform_admin' },
  unset: {},
  empty: { userId: '', buildingId: '', companyId: '', role: '' },
};
type CtxName = keyof typeof CONTEXTS;

const NONE: string[] = [];
/** Rows each context may see, per table. Anything not listed is expected to be invisible. */
const EXPECT: Record<string, Partial<Record<CtxName, string[]>>> = {
  // Not reachable by the web role at all (no privileges): see the permission test below.
  sandbox: {},
  organisation: {
    mgrA: ['A'],
    guardA: ['A'],
    adminA1: ['A'],
    adminA2: ['A'],
    mgrB: ['B'],
    pa: ['A', 'B'],
  },
  building: {
    mgrA: ['A'],
    guardA: ['A'],
    adminA1: ['A'],
    adminA2: ['A'],
    mgrB: ['B'],
    pa: ['A', 'B'],
  },
  gate: { mgrA: ['A'], guardA: ['A'], adminA1: ['A'], adminA2: ['A'], mgrB: ['B'] },
  company: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  user: {
    mgrA: ['mgrA', 'guardA', 'adminA1', 'adminA2'],
    guardA: ['guardA'],
    adminA1: ['adminA1'],
    adminA2: ['adminA2'],
    mgrB: ['mgrB'],
    pa: ['mgrA', 'guardA', 'adminA1', 'adminA2', 'mgrB', 'pa'],
  },
  membership: {
    mgrA: ['mgrA', 'guardA', 'adminA1', 'adminA2'],
    guardA: ['guardA'],
    adminA1: ['adminA1'],
    adminA2: ['adminA2'],
    mgrB: ['mgrB'],
    pa: ['mgrA', 'guardA', 'adminA1', 'adminA2', 'mgrB', 'pa'],
  },
  guard_device: { mgrA: ['A'], mgrB: ['B'] },
  session: {
    mgrA: ['mgrA'],
    guardA: ['guardA'],
    adminA1: ['adminA1'],
    adminA2: ['adminA2'],
    mgrB: ['mgrB'],
    pa: ['pa'],
  },
  otp_challenge: {
    mgrA: ['mgrA'],
    guardA: ['guardA'],
    adminA1: ['adminA1'],
    adminA2: ['adminA2'],
    mgrB: ['mgrB'],
    pa: ['pa'],
  },
  auth_token: { mgrA: ['A'], mgrB: ['B'], pa: ['A', 'B'] },
  vehicle: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  company_occupancy: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  visitor_pass: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  access_request: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  csv_import: { mgrA: ['A1', 'A2'], adminA1: ['A1'], adminA2: ['A2'], mgrB: ['B1'] },
  approval_token: { mgrA: ['A1', 'A2'], adminA1: ['A1'], adminA2: ['A2'], mgrB: ['B1'] },
  gate_event: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  plate_read: { mgrA: ['A'], guardA: ['A'], mgrB: ['B'] },
  notification: { mgrA: ['A1', 'A2'], adminA1: ['A1'], adminA2: ['A2'], mgrB: ['B1'] },
  blocklist_entry: { mgrA: ['A'], guardA: ['A'], mgrB: ['B'] },
  audit_log: { mgrA: ['A'], mgrB: ['B'] },
  // Stage 2 (ADR-016): counters and who is inside are read-only for the web role.
  building_occupancy: { mgrA: ['A'], guardA: ['A'], adminA1: ['A'], adminA2: ['A'], mgrB: ['B'] },
  vehicle_inside: {
    mgrA: ['A1', 'A2'],
    guardA: ['A1', 'A2'],
    adminA1: ['A1'],
    adminA2: ['A2'],
    mgrB: ['B1'],
  },
  gate_sync_issue: { mgrA: ['A'], mgrB: ['B'] },
};

/** SQL that returns one label-able key per row. Most tables use id; two differ. */
const KEY: Record<string, string> = {
  company_occupancy: 'company_id::text',
  building_occupancy: 'building_id::text',
  vehicle_inside: 'plate_norm',
  audit_log: `detail->>'label'`,
};
/** The column a single row is addressed by in the write tests. */
const KEYCOL: Record<string, string> = {
  company_occupancy: 'company_id',
  building_occupancy: 'building_id',
  vehicle_inside: 'plate_norm',
};
/** Rows created by other tests must not pollute the comparison. */
const FILTER: Record<string, string> = {
  audit_log: `action LIKE 'test.%'`,
  user: `email LIKE '%@example.com'`,
};
/** A harmless update that keeps each table's own constraints satisfied. */
const TOUCH: Record<string, string> = {
  user: 'display_name = display_name',
  company_occupancy: 'inside_count = inside_count',
  building_occupancy: 'inside_total = inside_total',
  vehicle_inside: 'since = since',
  audit_log: '',
};
/** Tables the app role may not update or delete rows in at all. */
const NO_DELETE = new Set([
  'organisation',
  'building',
  'sandbox',
  'gate_event',
  'audit_log',
  'user',
  'building_occupancy',
  'vehicle_inside',
]);

const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });

/** Runs fn in a transaction with the context set, always rolled back. */
async function inContext<T>(ctx: Ctx, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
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

/** Run a statement that may be refused; returns 'denied' on a database error, else the row count. */
async function attempt(ctx: Ctx, sql: string, params: unknown[] = []): Promise<number | 'denied'> {
  return inContext(ctx, async (c) => {
    try {
      const r = await c.query(sql, params);
      return r.rowCount ?? 0;
    } catch {
      return 'denied';
    }
  });
}

const labelOf = (table: string, id: string): string | undefined =>
  Object.entries(ROWS[table] ?? {}).find(([, v]) => v === id)?.[0];

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await app.end();
});

describe('the matrix covers every tenant table', () => {
  it('has an expectation for every table in the database', async () => {
    const { rows } = await admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
         AND relname NOT LIKE '\\_prisma%' ORDER BY relname`,
    );
    // worker_heartbeat holds one row of no tenant data (see its own test in roles-and-audit.test.ts).
    // demo_invite_use (hashes of owner invitations and a count), demo_control (the pause switch) and rate_limit (keyed
    // hashes and a count) hold no tenant data; only app_definer can touch them.
    const tables = rows
      .map((r) => r.relname)
      .filter(
        (t) => !['worker_heartbeat', 'demo_invite_use', 'demo_control', 'rate_limit'].includes(t),
      );
    expect(Object.keys(EXPECT).sort()).toEqual(tables.sort());
  });

  it('forces row level security on every table', async () => {
    const { rows } = await admin.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname NOT LIKE '\\_prisma%'`,
    );
    for (const r of rows) {
      expect({
        table: r.relname,
        enabled: r.relrowsecurity,
        forced: r.relforcerowsecurity,
      }).toEqual({
        table: r.relname,
        enabled: true,
        forced: true,
      });
    }
  });
});

describe('read isolation: each context sees exactly its rows', () => {
  for (const table of Object.keys(EXPECT)) {
    for (const ctxName of Object.keys(CONTEXTS)) {
      const expected = [...(EXPECT[table]![ctxName] ?? NONE)].sort();
      it(`${table} as ${ctxName} sees [${expected.join(', ')}]`, async () => {
        const key = KEY[table] ?? 'id::text';
        const where = FILTER[table] ? `WHERE ${FILTER[table]}` : '';
        const seen = await inContext(CONTEXTS[ctxName]!, async (c) => {
          try {
            const { rows } = await c.query<{ k: string }>(
              `SELECT ${key} AS k FROM "${table}" ${where}`,
            );
            return rows.map((r) =>
              table === 'audit_log' ? r.k : (labelOf(table, r.k) ?? `?${r.k}`),
            );
          } catch {
            return ['denied']; // a missing privilege counts as seeing nothing, but is reported below
          }
        });
        if (table === 'sandbox') {
          expect(seen).toEqual(['denied']);
        } else {
          expect([...seen].sort()).toEqual(expected);
        }
      });
    }
  }
});

describe('write isolation: crossing a boundary fails', () => {
  // A row of each table that belongs to building B (or, for the same-building case, to company A2).
  const foreign = (table: string, label: string): string | undefined => ROWS[table]?.[label];
  const foreignB = (table: string) =>
    foreign(table, 'B1') ?? foreign(table, 'B') ?? foreign(table, 'mgrB');
  const foreignA2 = (table: string) => foreign(table, 'A2') ?? foreign(table, 'adminA2');

  for (const table of Object.keys(EXPECT).filter((t) => t !== 'sandbox')) {
    const keyCol = KEYCOL[table] ?? 'id';
    const touch = TOUCH[table] ?? 'updated_at = updated_at';

    it(`${table}: other building's row cannot be updated or deleted by a building A manager`, async () => {
      const id = foreignB(table);
      if (!id || table === 'audit_log') return;
      for (const sql of [
        `UPDATE "${table}" SET ${touch} WHERE ${keyCol} = $1`,
        `DELETE FROM "${table}" WHERE ${keyCol} = $1`,
      ]) {
        expect([0, 'denied']).toContain(await attempt(CONTEXTS.mgrA!, sql, [id]));
      }
    });

    it(`${table}: another company's row (same building) cannot be touched by a company admin`, async () => {
      const id = foreignA2(table);
      if (!id || table === 'audit_log') return;
      for (const sql of [
        `UPDATE "${table}" SET ${touch} WHERE ${keyCol} = $1`,
        `DELETE FROM "${table}" WHERE ${keyCol} = $1`,
      ]) {
        expect([0, 'denied']).toContain(await attempt(CONTEXTS.adminA1!, sql, [id]));
      }
    });

    it(`${table}: an unset or empty context cannot update or delete anything`, async () => {
      for (const ctx of [CONTEXTS.unset!, CONTEXTS.empty!]) {
        for (const sql of [
          `UPDATE "${table}" SET ${touch} WHERE true`,
          `DELETE FROM "${table}" WHERE true`,
        ]) {
          if (table === 'audit_log' && sql.startsWith('UPDATE')) continue;
          expect([0, 'denied']).toContain(await attempt(ctx, sql));
        }
      }
    });
  }

  it('cannot insert a row into another building', async () => {
    const own = CONTEXTS.mgrA!;
    const cases: [string, string, unknown[]][] = [
      ['gate', `INSERT INTO gate (building_id, name) VALUES ($1,'x')`, [ID.buildingB]],
      ['company', `INSERT INTO company (building_id, name) VALUES ($1,'x')`, [ID.buildingB]],
      [
        'guard_device',
        `INSERT INTO guard_device (building_id, label, key_hmac) VALUES ($1,'x','k')`,
        [ID.buildingB],
      ],
      [
        'vehicle',
        `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,'MH12XX9999')`,
        [ID.buildingB, ID.companyB1],
      ],
      [
        'vehicle (mixed building and company)',
        `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,'MH12XX9998')`,
        [ID.buildingA, ID.companyB1],
      ],
      [
        'blocklist_entry',
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,'MH12XX9997')`,
        [ID.buildingB],
      ],
      [
        'audit_log',
        `INSERT INTO audit_log (building_id, actor_kind, action) VALUES ($1,'USER','x')`,
        [ID.buildingB],
      ],
    ];
    for (const [name, sql, params] of cases) {
      expect({ name, result: await attempt(own, sql, params) }).toEqual({ name, result: 'denied' });
    }
  });

  it('a company admin cannot insert into another company of the same building', async () => {
    const r = await attempt(
      CONTEXTS.adminA1!,
      `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,'MH12XX9996')`,
      [ID.buildingA, ID.companyA2],
    );
    expect(r).toBe('denied');
  });

  it('a guard cannot create companies, devices or blocklist entries', async () => {
    for (const [sql, params] of [
      [`INSERT INTO company (building_id, name) VALUES ($1,'x')`, [ID.buildingA]],
      [
        `INSERT INTO guard_device (building_id, label, key_hmac) VALUES ($1,'x','k2')`,
        [ID.buildingA],
      ],
      [
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,'MH12XX9995')`,
        [ID.buildingA],
      ],
    ] as [string, unknown[]][]) {
      expect(await attempt(CONTEXTS.guardA!, sql, params)).toBe('denied');
    }
  });

  it('a manager cannot grant manager or platform-admin memberships', async () => {
    for (const role of ['building_manager', 'platform_admin']) {
      const building = role === 'platform_admin' ? null : ID.buildingA;
      expect(
        await attempt(
          CONTEXTS.mgrA!,
          `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,$3::membership_role)`,
          [ID.adminA1, building, role],
        ),
      ).toBe('denied');
    }
  });

  it('the app role cannot delete organisations, buildings or sandboxes', async () => {
    expect(await attempt(CONTEXTS.pa!, `DELETE FROM organisation WHERE id = $1`, [ID.orgA])).toBe(
      'denied',
    );
    expect(await attempt(CONTEXTS.pa!, `DELETE FROM building WHERE id = $1`, [ID.buildingA])).toBe(
      'denied',
    );
    expect(await attempt(CONTEXTS.pa!, `DELETE FROM sandbox`)).toBe('denied');
  });

  it('gate events are append-only for the app role', async () => {
    for (const sql of [`UPDATE gate_event SET flagged = true`, `DELETE FROM gate_event`]) {
      expect(await attempt(CONTEXTS.mgrA!, sql)).toBe('denied');
    }
    for (const t of NO_DELETE) {
      if (['gate_event', 'audit_log', 'user'].includes(t)) continue;
      expect(await attempt(CONTEXTS.mgrA!, `DELETE FROM "${t}"`)).toBe('denied');
    }
  });
});
