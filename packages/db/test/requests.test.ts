import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken, newToken } from '@gatebay/shared';
import { env } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/**
 * Access requests, approval tokens and visitor passes (ADR-017). Every change goes through a database function that
 * makes one conditional UPDATE, so these tests call the functions as the web role.
 */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 8 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 6 });

interface Ctx {
  userId?: string;
  buildingId?: string;
  companyId?: string;
  role?: string;
}
const GUARD: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const MGR: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const CA1: Ctx = {
  userId: ID.adminA1,
  buildingId: ID.buildingA,
  companyId: ID.companyA1,
  role: 'company_admin',
};
const CA2: Ctx = {
  userId: ID.adminA2,
  buildingId: ID.buildingA,
  companyId: ID.companyA2,
  role: 'company_admin',
};

async function setCtx(c: pg.PoolClient, ctx: Ctx) {
  await c.query(
    `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
            set_config('app.company_id',$3,true), set_config('app.role',$4,true)`,
    [ctx.userId ?? '', ctx.buildingId ?? '', ctx.companyId ?? '', ctx.role ?? ''],
  );
}

/** Setup as superuser; `as()` switches to the web role. Always rolled back. */
async function scenario(fn: (c: pg.PoolClient, as: (ctx: Ctx) => Promise<void>) => Promise<void>) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await fn(c, async (ctx) => {
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE app_rw');
      await setCtx(c, ctx);
    });
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

const create = async (
  c: pg.PoolClient,
  plate: string,
  company = ID.companyA1,
  recipients: unknown[] = [],
) =>
  (
    await c.query(`SELECT * FROM request_create($1,$2,$3,$4::jsonb)`, [
      plate,
      company,
      'delivery',
      JSON.stringify(recipients),
    ])
  ).rows[0] as {
    out_status: string;
    out_id: string | null;
    out_deadline: Date;
    out_hard_deadline: Date;
  };

const decide = async (
  c: pg.PoolClient,
  id: string | null,
  approve: boolean,
  tokenHash: string | null = null,
) =>
  (await c.query(`SELECT * FROM request_decide($1::uuid,$2,$3)`, [id, approve, tokenHash]))
    .rows[0] as {
    out_status: string;
    out_current: string | null;
  };

const status = async (c: pg.PoolClient, id: string) =>
  (
    await c.query(
      `SELECT status, admit_until, decided_by, decided_channel FROM access_request WHERE id=$1`,
      [id],
    )
  ).rows[0];

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await app.end();
});

describe('creating a request', () => {
  it('a guard creates one with deadlines from the building settings; a repeat returns the same request', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const a = await create(c, 'MH12RQ0001', ID.companyA1, [
        { user_id: ID.adminA1, token_hash: 'deadline-test' },
      ]);
      expect(a.out_status).toBe('created');
      const mins = (a.out_deadline.getTime() - Date.now()) / 60000;
      expect(mins).toBeGreaterThan(4);
      expect(mins).toBeLessThan(6);
      const again = await create(c, 'MH12RQ0001');
      expect(again).toMatchObject({ out_status: 'duplicate', out_id: a.out_id });
      // Another company can have its own open request for the same plate.
      const b = await create(c, 'MH12RQ0001', ID.companyA2);
      expect(b.out_status).toBe('created');
      // Nobody was asked there, so the manager's turn starts now instead of after the waiting time.
      expect(b.out_deadline.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
      expect(b.out_hard_deadline.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
    });
  });

  it('refuses blocklisted plates, vehicles already inside, suspended companies and bad input', async () => {
    await scenario(async (c, as) => {
      await c.query(
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,'MH12RQ0002')`,
        [ID.buildingA],
      );
      await c.query(`UPDATE company SET status='SUSPENDED' WHERE id=$1`, [ID.companyA2]);
      await as(GUARD);
      expect((await create(c, 'MH12RQ0002')).out_status).toBe('blocklisted');
      expect((await create(c, 'MH12RQ0003', ID.companyA2)).out_status).toBe('company_unavailable');
      expect((await create(c, 'mh 12!')).out_status).toBe('invalid');
    });
  });

  it('company admins and other buildings cannot create requests', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      await c.query('SAVEPOINT s');
      await expect(create(c, 'MH12RQ0004')).rejects.toThrow(/not allowed/);
      await c.query('ROLLBACK TO SAVEPOINT s');
      await as({ userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' });
      // The company belongs to building A, so it is not available in building B.
      expect((await create(c, 'MH12RQ0004')).out_status).toBe('company_unavailable');
    });
  });

  it('only people who may answer receive a token', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const good = hashToken(newToken());
      const bad = hashToken(newToken());
      const r = await create(c, 'MH12RQ0005', ID.companyA1, [
        { user_id: ID.adminA1, token_hash: good },
        { user_id: ID.adminA2, token_hash: bad }, // admin of a different company
      ]);
      await c.query('RESET ROLE');
      const t = await c.query(`SELECT token_hash FROM approval_token WHERE access_request_id=$1`, [
        r.out_id,
      ]);
      expect(t.rows.map((x) => x.token_hash)).toEqual([good]);
    });
  });

  it('request_recipients lists the active admins of one company, for a guard only', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const r = await c.query(`SELECT user_id FROM request_recipients($1)`, [ID.companyA1]);
      expect(r.rows.map((x) => x.user_id)).toEqual([ID.adminA1]);
      await as(CA1);
      await c.query('SAVEPOINT s');
      await expect(c.query(`SELECT * FROM request_recipients($1)`, [ID.companyA1])).rejects.toThrow(
        /not allowed/,
      );
    });
  });
});

describe('answering a request', () => {
  it('the right company admin approves; the window starts; the second answer is "closed"', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const r = await create(c, 'MH12RQ0010');
      await as(CA1);
      const ok = await decide(c, r.out_id, true);
      expect(ok).toMatchObject({ out_status: 'approved', out_current: 'APPROVED' });
      await c.query('RESET ROLE');
      const s = await status(c, r.out_id!);
      expect(s).toMatchObject({
        status: 'APPROVED',
        decided_by: ID.adminA1,
        decided_channel: 'INBOX',
      });
      const hours = (s.admit_until.getTime() - Date.now()) / 3600_000;
      expect(hours).toBeGreaterThan(2.9);
      expect(hours).toBeLessThan(3.1);
      await as(MGR);
      expect(await decide(c, r.out_id, false)).toMatchObject({
        out_status: 'closed',
        out_current: 'APPROVED',
      });
    });
  });

  it("another company's admin, a guard and an outsider cannot answer", async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const r = await create(c, 'MH12RQ0011');
      for (const ctx of [
        CA2,
        GUARD,
        { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' },
      ]) {
        await as(ctx);
        const d = await decide(c, r.out_id, true);
        expect(['forbidden', 'not_found']).toContain(d.out_status);
      }
      await c.query('RESET ROLE');
      expect((await status(c, r.out_id!)).status).toBe('PENDING');
    });
  });

  it('a manager can answer a pending request, and an escalated one', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const r = await create(c, 'MH12RQ0012');
      await c.query('RESET ROLE');
      await c.query(`UPDATE access_request SET status='ESCALATED' WHERE id=$1`, [r.out_id]);
      await as(MGR);
      expect((await decide(c, r.out_id, false)).out_status).toBe('declined');
    });
  });

  it('nothing can answer a request after its hard deadline, even before the worker expires it', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const r = await create(c, 'MH12RQ0013');
      await c.query('RESET ROLE');
      await c.query(
        `UPDATE access_request SET deadline_at = now() - interval '2 seconds', hard_deadline_at = now() - interval '1 second' WHERE id=$1`,
        [r.out_id],
      );
      await as(CA1);
      expect((await decide(c, r.out_id, true)).out_status).toBe('closed');
    });
  });
});

describe('approval links', () => {
  async function withToken(c: pg.PoolClient, as: (x: Ctx) => Promise<void>, plate: string) {
    await as(GUARD);
    const token = newToken();
    const r = await create(c, plate, ID.companyA1, [
      { user_id: ID.adminA1, token_hash: hashToken(token) },
    ]);
    return { token, hash: hashToken(token), id: r.out_id! };
  }

  it('looking at the page changes nothing; the answer uses the token up', async () => {
    await scenario(async (c, as) => {
      const t = await withToken(c, as, 'MH12RQ0020');
      await as({}); // no context at all, as for a visitor to the link
      const page = (await c.query(`SELECT * FROM approval_public($1)`, [t.hash])).rows[0];
      expect(page).toMatchObject({
        plate_norm: 'MH12RQ0020',
        status: 'PENDING',
        token_used: false,
      });
      await c.query('RESET ROLE');
      expect((await status(c, t.id)).status).toBe('PENDING');
      await as({});
      expect(await decide(c, null, true, t.hash)).toMatchObject({ out_status: 'approved' });
      expect(await decide(c, null, false, t.hash)).toMatchObject({
        out_status: 'closed',
        out_current: 'APPROVED',
      });
      await c.query('RESET ROLE');
      const s = await status(c, t.id);
      expect(s).toMatchObject({
        status: 'APPROVED',
        decided_by: ID.adminA1,
        decided_channel: 'EMAIL_LINK',
      });
      const used = await c.query(`SELECT used_at FROM approval_token WHERE token_hash=$1`, [
        t.hash,
      ]);
      expect(used.rows[0].used_at).toBeInstanceOf(Date);
    });
  });

  it('an unknown or expired token, and a recipient who lost their role, cannot answer', async () => {
    await scenario(async (c, as) => {
      const t = await withToken(c, as, 'MH12RQ0021');
      await as({});
      expect((await decide(c, null, true, hashToken('nope'))).out_status).toBe('not_found');
      await c.query('RESET ROLE');
      await c.query(
        `UPDATE approval_token SET expires_at = now() - interval '1 minute' WHERE token_hash=$1`,
        [t.hash],
      );
      await as({});
      expect((await decide(c, null, true, t.hash)).out_status).toBe('token_expired');
      await c.query('RESET ROLE');
      await c.query(
        `UPDATE approval_token SET expires_at = now() + interval '1 hour' WHERE token_hash=$1`,
        [t.hash],
      );
      await c.query(`UPDATE "user" SET status='DISABLED' WHERE id=$1`, [ID.adminA1]);
      await as({});
      expect((await decide(c, null, true, t.hash)).out_status).toBe('forbidden');
    });
  });

  it('a link for an answered request says so and does not decide again', async () => {
    await scenario(async (c, as) => {
      const t = await withToken(c, as, 'MH12RQ0022');
      await as(MGR);
      await decide(c, t.id, false);
      await as({});
      expect(await decide(c, null, true, t.hash)).toMatchObject({
        out_status: 'closed',
        out_current: 'DECLINED',
      });
    });
  });
});

describe('two answers at once', () => {
  it('exactly one wins, and the loser is told what the winner chose', async () => {
    const plate = 'MH12RQ0030';
    const cg = await app.connect();
    let id = '';
    try {
      await cg.query('BEGIN');
      await setCtx(cg, GUARD);
      id = (await create(cg, plate)).out_id!;
      await cg.query('COMMIT');
    } finally {
      cg.release();
    }
    try {
      const answer = async (ctx: Ctx, approve: boolean) => {
        const c = await app.connect();
        try {
          await c.query('BEGIN');
          await setCtx(c, ctx);
          const r = await decide(c, id, approve);
          await c.query('COMMIT');
          return r.out_status;
        } finally {
          c.release();
        }
      };
      const results = await Promise.all([
        answer(CA1, true),
        answer(MGR, false),
        answer(CA1, true),
        answer(MGR, false),
      ]);
      expect(results.filter((s) => s === 'approved' || s === 'declined')).toHaveLength(1);
      expect(results.filter((s) => s === 'closed')).toHaveLength(3);
    } finally {
      await admin.query(`DELETE FROM audit_log WHERE subject_id=$1`, [id]).catch(() => undefined);
      await admin.query(`DELETE FROM access_request WHERE id=$1`, [id]);
    }
  });
});

describe('cancel and revoke', () => {
  it('a guard cancels while open; a manager revokes an unused approval; nothing else', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const a = await create(c, 'MH12RQ0040');
      expect((await c.query(`SELECT request_cancel($1) AS ok`, [a.out_id])).rows[0].ok).toBe(true);
      expect((await c.query(`SELECT request_cancel($1) AS ok`, [a.out_id])).rows[0].ok).toBe(false);
      const b = await create(c, 'MH12RQ0041');
      await as(CA1);
      await decide(c, b.out_id, true);
      await as(GUARD);
      await c.query('SAVEPOINT s');
      await expect(c.query(`SELECT request_revoke($1)`, [b.out_id])).rejects.toThrow(/not allowed/);
      await c.query('ROLLBACK TO SAVEPOINT s');
      await as(MGR);
      expect((await c.query(`SELECT request_revoke($1) AS ok`, [b.out_id])).rows[0].ok).toBe(true);
      expect((await c.query(`SELECT request_revoke($1) AS ok`, [b.out_id])).rows[0].ok).toBe(false);
    });
  });
});

describe('an approval at the gate', () => {
  const enter = async (
    c: pg.PoolClient,
    plate: string,
    basis: string | null,
    kind = 'REQUEST',
    reason = 'APPROVED_REQUEST',
  ) =>
    (
      await c.query(`SELECT * FROM gate_commit($1,$2,$3,'IN',$4,$5,false,$6,$7,now(),false)`, [
        randomUUID(),
        ID.gateA,
        ID.deviceA,
        plate,
        reason,
        basis ? kind : null,
        basis,
      ])
    ).rows[0] as { out_status: string };

  it('admits once, then the request is used; a revoked approval admits nobody', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const a = await create(c, 'MH12RQ0050');
      const b = await create(c, 'MH12RQ0051');
      await as(CA1);
      await decide(c, a.out_id, true);
      await decide(c, b.out_id, true);
      await as(MGR);
      await c.query(`SELECT request_revoke($1)`, [b.out_id]);
      await as(GUARD);
      expect((await enter(c, 'MH12RQ0050', a.out_id)).out_status).toMatch(/^accepted/);
      expect((await enter(c, 'MH12RQ0051', b.out_id)).out_status).toBe('rejected_basis');
      await c.query('RESET ROLE');
      expect(
        (await c.query(`SELECT consumed_at FROM access_request WHERE id=$1`, [a.out_id])).rows[0]
          .consumed_at,
      ).toBeInstanceOf(Date);
    });
  });

  it('a declined request admits nobody', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const a = await create(c, 'MH12RQ0052');
      await as(CA1);
      await decide(c, a.out_id, false);
      await as(GUARD);
      expect((await enter(c, 'MH12RQ0052', a.out_id)).out_status).toBe('rejected_basis');
    });
  });
});

describe('visitor passes', () => {
  const mk = async (c: pg.PoolClient, over: Partial<Record<string, unknown>> = {}) => {
    const a = {
      company: ID.companyA1,
      name: 'Visitor One',
      phone: null,
      email: null,
      plate: null,
      from: new Date(Date.now() - 60_000),
      to: new Date(Date.now() + 3 * 3600_000),
      max: 1,
      code: `code-${randomUUID()}`,
      token: hashToken(newToken()),
      ...over,
    };
    return (
      await c.query(`SELECT * FROM pass_create($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [
        randomUUID(),
        a.company,
        a.name,
        a.phone,
        a.email,
        a.plate,
        a.from,
        a.to,
        a.max,
        a.code,
        a.token,
      ])
    ).rows[0] as { out_status: string; out_id: string | null };
  };

  it('a company admin creates for their own company only; a manager for any', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      expect((await mk(c)).out_status).toBe('created');
      await c.query('SAVEPOINT s');
      await expect(mk(c, { company: ID.companyA2 })).rejects.toThrow(/not allowed/);
      await c.query('ROLLBACK TO SAVEPOINT s');
      await as(MGR);
      expect((await mk(c, { company: ID.companyA2 })).out_status).toBe('created');
      await as(GUARD);
      await c.query('SAVEPOINT s2');
      await expect(mk(c)).rejects.toThrow(/not allowed/);
    });
  });

  it('stops at 60 passes an hour for a person and 300 for a building', async () => {
    const add = (c: pg.PoolClient, n: number, by: string, age = '1 minute') =>
      c.query(
        `INSERT INTO visitor_pass (building_id, company_id, created_by, visitor_name, code_hmac, token_hash, valid_from,
                                   valid_to, created_at)
         SELECT $1, $2, $3, 'Many', gen_random_uuid()::text, gen_random_uuid()::text, now(), now() + interval '1 hour',
                now() - $5::interval
           FROM generate_series(1, $4::int)`,
        [ID.buildingA, ID.companyA1, by, n, age],
      );
    await scenario(async (c, as) => {
      await add(c, 300, ID.adminA1, '61 minutes'); // no longer counted
      await add(c, 59, ID.adminA1);
      await as(CA1);
      expect((await mk(c)).out_status).toBe('created');
      expect(await mk(c)).toMatchObject({ out_status: 'too_many', out_id: null });
      await as(MGR); // somebody else in the building still can
      expect((await mk(c)).out_status).toBe('created');
      await c.query('RESET ROLE');
      await add(c, 239, ID.adminA2);
      await as(MGR);
      expect((await mk(c)).out_status).toBe('too_many');
    });
  });

  it('rejects bad windows and reports a taken code', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      const ok = await mk(c, { code: 'same-code' });
      expect(ok.out_status).toBe('created');
      expect((await mk(c, { code: 'same-code' })).out_status).toBe('code_taken');
      expect((await mk(c, { to: new Date(Date.now() - 1000) })).out_status).toBe('invalid');
      expect((await mk(c, { to: new Date(Date.now() + 40 * 86400_000) })).out_status).toBe(
        'invalid',
      );
      expect((await mk(c, { max: 0 })).out_status).toBe('invalid');
      expect((await mk(c, { name: '  ' })).out_status).toBe('invalid');
    });
  });

  it('starts at most 90 days ahead, lasts at most 31 days, and never starts in the past (AC-PASS-2)', async () => {
    const at = (days: number) => new Date(Date.now() + days * 86400_000);
    await scenario(async (c, as) => {
      await as(CA1);
      const status = async (from: number, to: number) =>
        (await mk(c, { from: at(from), to: at(to) })).out_status;
      expect(await status(7, 10)).toBe('created');
      expect(await status(89.9, 120.9)).toBe('created');
      expect(await status(0, 31.04)).toBe('created'); // an hour over, for the night the clocks go back
      expect(await status(0, 31.1)).toBe('invalid');
      expect(await status(90.1, 91)).toBe('invalid');
      expect(await status(-0.01, 1)).toBe('invalid');
      expect(await status(2, 1)).toBe('invalid');
      expect((await mk(c, { from: null })).out_status).toBe('invalid');
    });
  });

  it('a pass that starts later is found by its code but does not admit before its time', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      const p = await mk(c, {
        code: 'code-later',
        from: new Date(Date.now() + 86400_000),
        to: new Date(Date.now() + 3 * 86400_000),
      });
      const enter = async () =>
        (
          await c.query(
            `SELECT * FROM gate_commit($1,$2,$3,'IN','MH12PS0077','PASS_VALID',false,'PASS',$4,now(),false)`,
            [randomUUID(), ID.gateA, ID.deviceA, p.out_id],
          )
        ).rows[0].out_status;
      await as(GUARD);
      expect((await c.query(`SELECT pass_resolve_code($1) AS id`, ['code-later'])).rows[0].id).toBe(
        p.out_id,
      );
      expect(await enter()).toBe('rejected_basis');
      await c.query('RESET ROLE');
      await c.query(
        `UPDATE visitor_pass SET valid_from = now() - interval '1 minute' WHERE id = $1`,
        [p.out_id],
      );
      await as(GUARD);
      expect(await enter()).toBe('accepted');
    });
  });

  it('a guard finds a pass by code, enters once, binds the plate, and cannot reuse it', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      const p = await mk(c, { code: 'code-find' });
      await as(GUARD);
      const found = (await c.query(`SELECT pass_resolve_code($1) AS id`, ['code-find'])).rows[0].id;
      expect(found).toBe(p.out_id);
      expect((await c.query(`SELECT pass_resolve_code($1) AS id`, ['nope'])).rows[0].id).toBeNull();
      const e = (
        await c.query(
          `SELECT * FROM gate_commit($1,$2,$3,'IN','MH12PS0001','PASS_VALID',false,'PASS',$4,now(),false)`,
          [randomUUID(), ID.gateA, ID.deviceA, p.out_id],
        )
      ).rows[0];
      expect(e.out_status).toMatch(/^accepted/);
      await c.query('RESET ROLE');
      const row = (
        await c.query(`SELECT plate_norm, entries_used, status FROM visitor_pass WHERE id=$1`, [
          p.out_id,
        ])
      ).rows[0];
      expect(row).toMatchObject({ plate_norm: 'MH12PS0001', entries_used: 1 });
      expect(row.status).toBe('USED');
      await as(GUARD);
      // A used-up pass is no longer found, so it cannot be used again.
      expect(
        (await c.query(`SELECT pass_resolve_code($1) AS id`, ['code-find'])).rows[0].id,
      ).toBeNull();
    });
  });

  it('revoking stops it; the public page shows only what the visitor needs', async () => {
    await scenario(async (c, as) => {
      await as(CA1);
      const token = newToken();
      const p = await mk(c, { code: 'code-rev', token: hashToken(token), name: 'Asha K' });
      await as({});
      const page = (await c.query(`SELECT * FROM pass_public($1)`, [hashToken(token)])).rows[0];
      expect(Object.keys(page).sort()).toEqual([
        'building_name',
        'company_name',
        'entries_used',
        'max_entries',
        'plate_norm',
        'status',
        'timezone',
        'valid_from',
        'valid_to',
        'visitor_name',
      ]);
      await as(CA2);
      await c.query('SAVEPOINT s');
      await expect(c.query(`SELECT pass_revoke($1)`, [p.out_id])).rejects.toThrow(/not allowed/);
      await c.query('ROLLBACK TO SAVEPOINT s');
      await as(CA1);
      expect((await c.query(`SELECT pass_revoke($1) AS ok`, [p.out_id])).rows[0].ok).toBe(true);
      await as(GUARD);
      expect(
        (await c.query(`SELECT pass_resolve_code($1) AS id`, ['code-rev'])).rows[0].id,
      ).toBeNull();
    });
  });
});

describe('the web role cannot write these tables itself', () => {
  it('direct inserts and updates are refused', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      for (const sql of [
        `INSERT INTO access_request (building_id, company_id, plate_norm, deadline_at, hard_deadline_at)
           VALUES ('${ID.buildingA}','${ID.companyA1}','MH12XX0001', now(), now())`,
        `UPDATE access_request SET status='APPROVED'`,
        `INSERT INTO approval_token (building_id, access_request_id, token_hash, channel, expires_at)
           VALUES ('${ID.buildingA}', gen_random_uuid(), 'x', 'EMAIL', now())`,
        `UPDATE visitor_pass SET status='ACTIVE'`,
      ]) {
        await c.query('SAVEPOINT s');
        await expect(c.query(sql)).rejects.toThrow(/permission denied|row-level security|violates/);
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
    });
  });
});
