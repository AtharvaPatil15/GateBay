import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/** Roles, privileges, audit append-only behaviour and definer functions (doc 03 sections 3.1, 3.3, 3.5). */
const env = (k: string): string => {
  const v = process.env[k];
  if (!v)
    throw new Error(`${k} is not set. Copy .env.example to .env and run npm run db:up first.`);
  return v;
};
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const worker = new pg.Pool({ connectionString: env('DATABASE_URL_WORKER'), max: 2 });
const retention = new pg.Pool({ connectionString: env('DATABASE_URL_AUDIT_RETENTION'), max: 2 });

const denied = async (p: pg.Pool, sql: string, params: unknown[] = []): Promise<boolean> => {
  try {
    await p.query(sql, params);
    return false;
  } catch {
    return true;
  }
};

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end(), worker.end(), retention.end()]);
});

describe('role attributes', () => {
  it('only app_worker bypasses RLS; no application role is a superuser or the owner of any table', async () => {
    const { rows } = await admin.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
        WHERE rolname IN ('app_rw','app_worker','app_definer','audit_retention','support_ro','app_migrate')`,
    );
    const by = Object.fromEntries(rows.map((r) => [r.rolname, r]));
    expect(rows).toHaveLength(6);
    for (const r of rows) expect(r.rolsuper).toBe(false);
    expect(by.app_worker?.rolbypassrls).toBe(true);
    for (const n of ['app_rw', 'app_definer', 'audit_retention', 'support_ro', 'app_migrate'])
      expect(by[n]?.rolbypassrls).toBe(false);

    const owners = await admin.query<{ tableowner: string }>(
      `SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(owners.rows.map((r) => r.tableowner)).toEqual(['app_migrate']);
  });

  it('app_definer cannot log in', async () => {
    const { rows } = await admin.query(
      `SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_definer'`,
    );
    expect(rows[0].rolcanlogin).toBe(false);
  });
});

describe('password hashes', () => {
  it('app_rw and app_worker cannot read password_hash, even with RLS bypassed', async () => {
    expect(await denied(app, `SELECT password_hash FROM "user"`)).toBe(true);
    expect(await denied(worker, `SELECT password_hash FROM "user"`)).toBe(true);
    expect(await denied(app, `SELECT * FROM "user"`)).toBe(true);
  });
  it('app_rw cannot write password_hash or mfa_enabled', async () => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `SELECT set_config('app.user_id',$1,true), set_config('app.role','building_manager',true)`,
        [ID.mgrA],
      );
      for (const col of ['password_hash', 'mfa_enabled']) {
        await c.query('SAVEPOINT s');
        await expect(
          c.query(`UPDATE "user" SET ${col} = ${col} WHERE id = $1`, [ID.mgrA]),
        ).rejects.toThrow(/permission denied/);
        await c.query('ROLLBACK TO s');
      }
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('audit log is append-only', () => {
  it('app_rw and app_worker can insert and select, never update or delete', async () => {
    for (const p of [app, worker]) {
      expect(await denied(p, `UPDATE audit_log SET action = 'x'`)).toBe(true);
      expect(await denied(p, `DELETE FROM audit_log`)).toBe(true);
      expect(await denied(p, `TRUNCATE audit_log`)).toBe(true);
    }
    // the worker (which bypasses RLS) can append
    await worker.query(
      `INSERT INTO audit_log (building_id, actor_kind, action, detail) VALUES (NULL,'SYSTEM','test.worker','{"label":"w"}')`,
    );
    // a request can only append a row about itself (actor = the signed-in user), so one with no context cannot
    expect(
      await denied(
        app,
        `INSERT INTO audit_log (building_id, actor_kind, action) VALUES ($1,'USER','test.x')`,
        [ID.buildingA],
      ),
    ).toBe(true);
    expect(
      await denied(
        app,
        `INSERT INTO audit_log (actor_kind, action, detail) VALUES ('USER','test.login_failed','{"label":"n"}')`,
      ),
    ).toBe(true);
  });

  it('even a superuser is stopped by the append-only trigger', async () => {
    await expect(admin.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(/append-only/);
    await expect(admin.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
    await expect(admin.query(`TRUNCATE audit_log`)).rejects.toThrow(/append-only/);
  });

  it('audit_retention deletes only rows past retention and rows of buildings that no longer exist', async () => {
    const ghost = randomUUID(); // a building that does not exist (a deleted sandbox)
    const c = await admin.connect();
    try {
      await c.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_delete'); // fixture rows with old dates
      await c.query(
        `INSERT INTO audit_log (building_id, actor_kind, action, at, detail) VALUES
          ($1,'SYSTEM','test.old',      now() - interval '25 months','{"label":"old"}'),
          ($1,'SYSTEM','test.recent',   now() - interval '1 month',  '{"label":"recent"}'),
          ($2,'SYSTEM','test.ghost_old',now() - interval '2 days',   '{"label":"ghost_old"}'),
          ($2,'SYSTEM','test.ghost_new',now(),                       '{"label":"ghost_new"}')`,
        [ID.buildingA, ghost],
      );
    } finally {
      await c.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_delete');
      c.release();
    }
    await retention.query(`DELETE FROM audit_log`);
    const left = await admin.query<{ label: string }>(
      `SELECT detail->>'label' AS label FROM audit_log WHERE action LIKE 'test.%'`,
    );
    const labels = left.rows.map((r) => r.label);
    expect(labels).not.toContain('old');
    expect(labels).not.toContain('ghost_old');
    expect(labels).toContain('recent');
    expect(labels).toContain('ghost_new');
    expect(labels).toContain('A'); // fixture rows of a live building are untouched
    expect(await denied(retention, `SELECT * FROM "vehicle"`)).toBe(true);
  });
});

describe('definer functions (paths with no tenant context)', () => {
  const asApp = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]) =>
    (await app.query<T>(sql, params)).rows;

  it('are executable by app_rw and not by anyone else', async () => {
    expect(await denied(retention, `SELECT * FROM resolve_pass_token('x')`)).toBe(true);
    expect(await denied(worker, `SELECT * FROM auth_lookup_user('a@example.com')`)).toBe(true);
    expect(await denied(app, `SELECT * FROM resolve_pass_token('x')`)).toBe(false);
  });

  it('auth_lookup_user returns the hash and memberships without any context', async () => {
    const rows = await asApp<{
      id: string;
      password_hash: string;
      memberships: { role: string }[];
    }>(`SELECT * FROM auth_lookup_user($1)`, ['MGR.A@example.com']);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(ID.mgrA);
    expect(rows[0]!.password_hash).toBe('not-a-real-hash');
    expect(rows[0]!.memberships.map((m) => m.role)).toEqual(['building_manager']);
    expect(await asApp(`SELECT * FROM auth_lookup_user($1)`, ['nobody@example.com'])).toEqual([]);
  });

  it('resolve_session maps a cookie hash to identity, building and role', async () => {
    const [row] = await asApp<{ user_id: string; active_building_id: string; role: string }>(
      `SELECT * FROM resolve_session($1)`,
      [`session-${ROWS.session!.mgrA}`],
    );
    expect(row).toMatchObject({
      user_id: ID.mgrA,
      active_building_id: ID.buildingA,
      role: 'building_manager',
    });
    expect(await asApp(`SELECT * FROM resolve_session($1)`, ['unknown'])).toEqual([]);
  });

  it('resolve_device, resolve_pass_token, resolve_approval_token and resolve_auth_token work', async () => {
    expect((await asApp(`SELECT * FROM resolve_device($1)`, ['key-a']))[0]).toMatchObject({
      device_id: ID.deviceA,
      building_id: ID.buildingA,
    });
    expect((await asApp(`SELECT * FROM resolve_pass_token($1)`, ['tok-a1']))[0]).toMatchObject({
      building_id: ID.buildingA,
    });
    expect((await asApp(`SELECT * FROM resolve_approval_token($1)`, ['appr-a1']))[0]).toMatchObject(
      {
        building_id: ID.buildingA,
        company_id: ID.companyA1,
        recipient_user_id: ID.adminA1,
        request_status: 'PENDING',
      },
    );
    expect(
      await asApp(`SELECT * FROM resolve_auth_token($1,'INVITATION')`, ['invite-a']),
    ).toHaveLength(1);
    // wrong kind does not match
    expect(
      await asApp(`SELECT * FROM resolve_auth_token($1,'PASSWORD_RESET')`, ['invite-a']),
    ).toHaveLength(0);
  });

  it('return only the documented columns', async () => {
    const cols = async (fn: string) =>
      (await admin.query(`SELECT * FROM ${fn} LIMIT 0`)).fields.map((f) => f.name);
    expect(await cols(`resolve_pass_token('x')`)).toEqual(['pass_id', 'building_id']);
    expect(await cols(`resolve_device('x')`)).toEqual(['device_id', 'building_id', 'revoked_at']);
    expect(await cols(`resolve_approval_token('x')`)).toEqual([
      'token_id',
      'access_request_id',
      'building_id',
      'company_id',
      'recipient_user_id',
      'expires_at',
      'used_at',
      'request_status',
    ]);
  });

  it('are SECURITY DEFINER, owned by app_definer, with a fixed search_path', async () => {
    const { rows } = await admin.query<{
      proname: string;
      owner: string;
      secdef: boolean;
      cfg: string[] | null;
    }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef, p.proconfig AS cfg
         FROM pg_proc p WHERE pronamespace = 'public'::regnamespace
          AND proname IN ('auth_lookup_user','resolve_session','resolve_device','resolve_approval_token','resolve_pass_token','resolve_auth_token')`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.owner).toBe('app_definer');
      expect(r.secdef).toBe(true);
      expect(r.cfg?.some((c) => c.startsWith('search_path='))).toBe(true);
    }
  });
});

/**
 * Known issue 46: app_definer reads (and in places writes) across tenants, and each of its functions has to scope
 * itself. Adding a function to that role is therefore a security decision: this list makes it a deliberate one.
 */
const DEFINER_FUNCTIONS = [
  'accept_invitation',
  'account_unchanged',
  'app_is_platform_admin',
  'app_manages_user',
  'approval_public',
  'audit_home_building',
  'auth_lookup_user',
  'building_create_occupancy',
  'change_membership',
  'code_step_open',
  'company_suspended',
  'create_password_reset',
  'demo_create_sandbox',
  'demo_device_of',
  'demo_is_paused',
  'demo_live_count',
  'demo_outbox',
  'demo_set_paused',
  'demo_target',
  'demo_use_invite',
  'ensure_building_occupancy',
  'gate_close_paired',
  'gate_commit',
  'gate_facts',
  'gate_quarantine',
  'gate_refuse',
  'invite_user',
  'membership_audit',
  'otp_attempt',
  'pass_create',
  'pass_public',
  'pass_resolve_code',
  'pass_revoke',
  'platform_admin_create',
  'platform_building_create',
  'platform_buildings',
  'platform_manager_invite',
  'queue_pass_message',
  'queue_request_message',
  'rate_limit_clear',
  'rate_limit_refund',
  'rate_limit_sweep',
  'rate_limit_take',
  'request_cancel',
  'request_create',
  'request_decide',
  'request_may_answer',
  'request_recipients',
  'request_revoke',
  'reset_password',
  'resolve_approval_token',
  'resolve_auth_token',
  'resolve_device',
  'resolve_pass_token',
  'resolve_session',
  'resolve_sync_issue',
  'revoke_device',
  'session_open',
  'session_register_key',
  'session_touch',
  'set_user_status',
  'user_close_code_steps',
];

describe('the functions owned by app_definer (known issue 46)', () => {
  it('are exactly the reviewed list, all SECURITY DEFINER with a fixed search_path', async () => {
    const { rows } = await admin.query<{ proname: string; secdef: boolean; cfg: string[] | null }>(
      `SELECT p.proname, p.prosecdef AS secdef, p.proconfig AS cfg FROM pg_proc p
        WHERE p.proowner = 'app_definer'::regrole ORDER BY p.proname`,
    );
    expect(rows.map((r) => r.proname)).toEqual([...DEFINER_FUNCTIONS].sort());
    for (const r of rows) {
      expect(r.secdef, r.proname).toBe(true);
      expect(
        r.cfg?.some((c) => c.startsWith('search_path=')),
        r.proname,
      ).toBe(true);
    }
  });

  it('cannot be called by PUBLIC (trigger functions cannot be called directly at all)', async () => {
    const { rows } = await admin.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p
        WHERE p.proowner = 'app_definer'::regrole AND p.prorettype <> 'trigger'::regtype
          AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0))`,
    );
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});

describe('deleting a sandbox', () => {
  it('app_worker removes everything under it and leaves the audit log and the other sandbox alone', async () => {
    await worker.query(`DELETE FROM sandbox WHERE id = $1`, [ID.sandboxA]);
    const count = async (sql: string, p: unknown[]) =>
      (await admin.query<{ n: number }>(sql, p)).rows[0]!.n;
    for (const t of [
      'gate',
      'company',
      'vehicle',
      'visitor_pass',
      'access_request',
      'approval_token',
      'gate_event',
      'plate_read',
      'notification',
      'blocklist_entry',
      'csv_import',
      'guard_device',
      'company_occupancy',
    ]) {
      expect(
        await count(`SELECT count(*)::int AS n FROM "${t}" WHERE building_id = $1`, [ID.buildingA]),
        `${t} rows left`,
      ).toBe(0);
    }
    expect(
      await count(`SELECT count(*)::int AS n FROM building WHERE id = $1`, [ID.buildingA]),
    ).toBe(0);
    expect(
      await count(`SELECT count(*)::int AS n FROM organisation WHERE id = $1`, [ID.orgA]),
    ).toBe(0);
    expect(
      await count(`SELECT count(*)::int AS n FROM "user" WHERE sandbox_id = $1`, [ID.sandboxA]),
    ).toBe(0);
    expect(
      await count(`SELECT count(*)::int AS n FROM session WHERE user_id = $1`, [ID.mgrA]),
    ).toBe(0);
    // the audit log has no foreign keys, so it survives (retention removes it later)
    expect(
      await count(
        `SELECT count(*)::int AS n FROM audit_log WHERE building_id = $1 AND action = 'test.a'`,
        [ID.buildingA],
      ),
    ).toBe(1);
    // sandbox B is untouched
    expect(
      await count(`SELECT count(*)::int AS n FROM vehicle WHERE building_id = $1`, [ID.buildingB]),
    ).toBe(1);
  });
});

describe('worker heartbeat', () => {
  it('can be read by the web role, and changed only by the worker', async () => {
    expect((await app.query('SELECT beat_at FROM worker_heartbeat')).rowCount).toBe(1);
    for (const sql of [
      'UPDATE worker_heartbeat SET beat_at = now()',
      'DELETE FROM worker_heartbeat',
      'INSERT INTO worker_heartbeat (id) VALUES (2)',
    ])
      expect(await denied(app, sql)).toBe(true);
    await worker.query('UPDATE worker_heartbeat SET beat_at = now()');
  });
});
