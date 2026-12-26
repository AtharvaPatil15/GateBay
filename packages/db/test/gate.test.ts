import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/**
 * The gate functions (ADR-016). The web role cannot write gate events directly; gate_commit and gate_refuse
 * check the claimed basis again under the occupancy locks and set `flagged` themselves.
 * Each test runs in a transaction on the admin connection that switches to the app role, then rolls back.
 */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 6 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 4 });

interface Ctx {
  userId?: string;
  buildingId?: string;
  companyId?: string;
  role?: string;
}
const GUARD: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const MANAGER: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };

async function setContext(c: pg.PoolClient, ctx: Ctx) {
  await c.query(
    `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
            set_config('app.company_id',$3,true), set_config('app.role',$4,true)`,
    [ctx.userId ?? '', ctx.buildingId ?? '', ctx.companyId ?? '', ctx.role ?? ''],
  );
}

/** Setup runs as the superuser; `as()` switches to the real web role with a request context. */
async function scenario(fn: (c: pg.PoolClient, as: (ctx: Ctx) => Promise<void>) => Promise<void>) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    const as = async (ctx: Ctx) => {
      await c.query('RESET ROLE');
      await c.query('SET LOCAL ROLE app_rw');
      await setContext(c, ctx);
    };
    await fn(c, as);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

interface CommitArgs {
  id?: string;
  dir?: 'IN' | 'OUT';
  plate: string;
  reason?: string;
  flagged?: boolean;
  kind?: 'VEHICLE' | 'PASS' | 'REQUEST' | null;
  basis?: string | null;
  at?: Date;
  offline?: boolean;
  gate?: string;
  device?: string | null;
}
async function commit(c: pg.PoolClient, a: CommitArgs) {
  const { rows } = await c.query(
    `SELECT * FROM gate_commit($1,$2,$3,$4::gate_direction,$5,$6,$7,$8,$9,$10,$11)`,
    [
      a.id ?? randomUUID(),
      a.gate ?? ID.gateA,
      a.device === undefined ? ID.deviceA : a.device,
      a.dir ?? 'IN',
      a.plate,
      a.reason ?? 'REG_ACTIVE_OK',
      a.flagged ?? false,
      a.kind ?? null,
      a.basis ?? null,
      a.at ?? new Date(),
      a.offline ?? false,
    ],
  );
  return rows[0] as {
    out_status: string;
    out_event_id: string | null;
    out_flagged: boolean | null;
  };
}

async function addVehicle(
  c: pg.PoolClient,
  plate: string,
  company = ID.companyA1,
): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,$3) RETURNING id`,
    [ID.buildingA, company, plate],
  );
  return rows[0].id;
}
async function counts(c: pg.PoolClient, company = ID.companyA1) {
  const b = await c.query(`SELECT inside_total FROM building_occupancy WHERE building_id = $1`, [
    ID.buildingA,
  ]);
  const k = await c.query(`SELECT inside_count FROM company_occupancy WHERE company_id = $1`, [
    company,
  ]);
  return { building: b.rows[0].inside_total as number, company: k.rows[0].inside_count as number };
}
const NOW_PLUS = (h: number) => new Date(Date.now() + h * 3600_000);

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await app.end();
});

describe('who may call and write', () => {
  it('the web role cannot insert gate events or touch the counters directly', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      for (const sql of [
        `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, occurred_at)
         VALUES (gen_random_uuid(), '${ID.buildingA}', '${ID.gateA}', 'MH12AB9999', 'IN', 'ALLOWED', 'REG_ACTIVE_OK', now())`,
        `UPDATE building_occupancy SET inside_total = 0`,
        `UPDATE company_occupancy SET inside_count = 0`,
        `DELETE FROM vehicle_inside`,
        `INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, since) VALUES ('${ID.buildingA}', 'MH12AB9998', gen_random_uuid(), now())`,
      ]) {
        await c.query('SAVEPOINT s');
        await expect(c.query(sql)).rejects.toThrow(/permission denied|row-level security|violates/);
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
    });
  });

  it('only a guard or a building manager can use the gate functions', async () => {
    await scenario(async (c, as) => {
      for (const ctx of [
        {
          userId: ID.adminA1,
          buildingId: ID.buildingA,
          companyId: ID.companyA1,
          role: 'company_admin',
        },
        { userId: ID.pa, role: 'platform_admin' },
        {},
      ] as Ctx[]) {
        await as(ctx);
        await c.query('SAVEPOINT s');
        await expect(c.query(`SELECT gate_facts('MH12AB1001', NULL, NULL, false)`)).rejects.toThrow(
          /forbidden/,
        );
        await c.query('ROLLBACK TO SAVEPOINT s');
        await c.query('SAVEPOINT s');
        await expect(commit(c, { plate: 'MH12AB1001' })).rejects.toThrow(/forbidden/);
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
    });
  });

  it('a guard in another building cannot use this building gate', async () => {
    await scenario(async (c, as) => {
      await as({ userId: ID.guardA, buildingId: ID.buildingB, role: 'guard' });
      expect((await commit(c, { plate: 'MH12AB1001', gate: ID.gateA })).out_status).toBe(
        'rejected_gate',
      );
    });
  });
});

describe('gate_facts', () => {
  it('describes a registered vehicle with its company usage', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0001');
      await as(GUARD);
      const { rows } = await c.query(`SELECT gate_facts('MH12XY0001', NULL, NULL, false) AS f`);
      const f = rows[0].f;
      expect(f.vehicle).toMatchObject({
        id: vid,
        active: true,
        company: { id: ID.companyA1, status: 'ACTIVE', bayLimit: 10 },
      });
      expect(f.settings).toMatchObject({ quotaMode: 'WARN', unknownPolicy: 'REQUIRE_APPROVAL' });
      expect(f).toMatchObject({
        blocklisted: false,
        alreadyInside: false,
        request: null,
        pass: null,
      });
    });
  });

  it('reports an unknown plate as no vehicle, and rejects a malformed plate', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const { rows } = await c.query(`SELECT gate_facts('MH12QQ0000', NULL, NULL, false) AS f`);
      expect(rows[0].f.vehicle).toBeNull();
      await c.query('SAVEPOINT s');
      await expect(c.query(`SELECT gate_facts('mh 12', NULL, NULL, false)`)).rejects.toThrow(
        /invalid plate/,
      );
      await c.query('ROLLBACK TO SAVEPOINT s');
    });
  });
});

describe('check-in and check-out', () => {
  it('admits a registered vehicle, counts it once, and releases the bay on exit', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0002');
      await as(GUARD);
      const before = await counts(c);
      const r = await commit(c, { plate: 'MH12XY0002', kind: 'VEHICLE', basis: vid });
      expect(r).toMatchObject({ out_status: 'accepted', out_flagged: false });
      expect(await counts(c)).toEqual({
        building: before.building + 1,
        company: before.company + 1,
      });
      const inside = await c.query(
        `SELECT company_counted FROM vehicle_inside WHERE plate_norm = 'MH12XY0002'`,
      );
      expect(inside.rows).toEqual([{ company_counted: true }]);

      const out = await commit(c, { plate: 'MH12XY0002', dir: 'OUT', reason: 'EXIT' });
      expect(out.out_status).toBe('accepted');
      expect(await counts(c)).toEqual(before);
      expect(
        (await c.query(`SELECT 1 FROM vehicle_inside WHERE plate_norm = 'MH12XY0002'`)).rowCount,
      ).toBe(0);
    });
  });

  it('writes an audit row for the event', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0003');
      await as(GUARD);
      const r = await commit(c, { plate: 'MH12XY0003', kind: 'VEHICLE', basis: vid });
      await c.query('RESET ROLE');
      const a = await c.query(`SELECT actor_kind, action FROM audit_log WHERE subject_id = $1`, [
        r.out_event_id,
      ]);
      expect(a.rows).toEqual([{ actor_kind: 'DEVICE', action: 'gate.in' }]);
    });
  });

  it('is idempotent on the client event id', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0004');
      await as(GUARD);
      const before = await counts(c);
      const id = randomUUID();
      const first = await commit(c, { id, plate: 'MH12XY0004', kind: 'VEHICLE', basis: vid });
      const again = await commit(c, { id, plate: 'MH12XY0004', kind: 'VEHICLE', basis: vid });
      expect(again).toMatchObject({ out_status: 'duplicate', out_event_id: first.out_event_id });
      expect((await counts(c)).building).toBe(before.building + 1);
    });
  });

  it('refuses a second entry for a vehicle that is already inside', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0005');
      await as(GUARD);
      await commit(c, { plate: 'MH12XY0005', kind: 'VEHICLE', basis: vid });
      const before = await counts(c);
      expect(
        (await commit(c, { plate: 'MH12XY0005', kind: 'VEHICLE', basis: vid })).out_status,
      ).toBe('rejected_already_inside');
      expect(await counts(c)).toEqual(before);
    });
  });

  it('records an exit without an entry as flagged and lists it for the manager', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const before = await counts(c);
      const r = await commit(c, { plate: 'MH12XY0006', dir: 'OUT', reason: 'EXIT' });
      expect(r).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      expect(await counts(c)).toEqual(before);
      await as(MANAGER);
      const i = await c.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = 'MH12XY0006'`);
      expect(i.rows).toEqual([{ kind: 'OUT_WITHOUT_IN' }]);
    });
  });

  it('an unknown car counts towards the building only, and leaves cleanly', async () => {
    await scenario(async (c, as) => {
      await c.query(`UPDATE building SET unknown_policy = 'ADMIT_AND_FLAG' WHERE id = $1`, [
        ID.buildingA,
      ]);
      await as(GUARD);
      const before = await counts(c);
      const r = await commit(c, { plate: 'MH12XY0007', reason: 'UNKNOWN_FLAG' });
      expect(r).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      expect(await counts(c)).toEqual({ building: before.building + 1, company: before.company });
      await commit(c, { plate: 'MH12XY0007', dir: 'OUT', reason: 'EXIT' });
      expect(await counts(c)).toEqual(before);
    });
  });
});

describe('forged or stale claims are rejected', () => {
  it('a vehicle basis for another plate, an inactive vehicle, a suspended company', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0010');
      const inactive = await addVehicle(c, 'MH12XY0011');
      const suspendedVeh = await addVehicle(c, 'MH12XY0012', ID.companyA2);
      await c.query(`UPDATE vehicle SET active = false WHERE id = $1`, [inactive]);
      await c.query(`UPDATE company SET status = 'SUSPENDED' WHERE id = $1`, [ID.companyA2]);
      await as(GUARD);
      const go = (plate: string, basis: string) =>
        commit(c, { plate, kind: 'VEHICLE', basis }).then((r) => r.out_status);
      expect(await go('MH12XY0099', vid)).toBe('rejected_basis');
      expect(await go('MH12XY0011', inactive)).toBe('rejected_basis');
      expect(await go('MH12XY0012', suspendedVeh)).toBe('rejected_basis');
    });
  });

  it('an expired registration', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0013');
      await c.query(`UPDATE vehicle SET valid_until = current_date - 2 WHERE id = $1`, [vid]);
      await as(GUARD);
      expect(
        (await commit(c, { plate: 'MH12XY0013', kind: 'VEHICLE', basis: vid })).out_status,
      ).toBe('rejected_basis');
    });
  });

  it('an unknown plate when the policy requires approval, or a plate that is registered', async () => {
    await scenario(async (c, as) => {
      await addVehicle(c, 'MH12XY0014');
      await as(GUARD);
      expect((await commit(c, { plate: 'MH12XY0015', reason: 'UNKNOWN_FLAG' })).out_status).toBe(
        'rejected_basis',
      );
      await c.query('RESET ROLE');
      await c.query(`UPDATE building SET unknown_policy = 'ADMIT_AND_FLAG' WHERE id = $1`, [
        ID.buildingA,
      ]);
      await as(GUARD);
      expect((await commit(c, { plate: 'MH12XY0014', reason: 'UNKNOWN_FLAG' })).out_status).toBe(
        'rejected_basis',
      );
      expect((await commit(c, { plate: 'MH12XY0015', reason: 'UNKNOWN_FLAG' })).out_status).toBe(
        'accepted_flagged',
      );
    });
  });

  it('a reason that is not an admission, a mismatched reason, or a basis kind that does not exist', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0016');
      await as(GUARD);
      const go = (reason: string, kind: 'VEHICLE' | 'PASS' | null = 'VEHICLE') =>
        commit(c, { plate: 'MH12XY0016', kind, basis: vid, reason }).then((r) => r.out_status);
      expect(await go('UNKNOWN_ASK')).toBe('rejected_reason');
      expect(await go('PASS_VALID')).toBe('rejected_basis');
      const odd = await c.query(
        `SELECT * FROM gate_commit($1,$2,$3,'IN','MH12XY0016','REG_ACTIVE_OK',false,'MAGIC',NULL,now(),false)`,
        [randomUUID(), ID.gateA, ID.deviceA],
      );
      expect(odd.rows[0].out_status).toBe('rejected_basis');
    });
  });

  it('a blocklisted plate is rejected whatever the basis, and the denial can be recorded once', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0017');
      await c.query(
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1, 'MH12XY0017')`,
        [ID.buildingA],
      );
      await as(GUARD);
      expect(
        (await commit(c, { plate: 'MH12XY0017', kind: 'VEHICLE', basis: vid })).out_status,
      ).toBe('rejected_blocklisted');
      const id = randomUUID();
      const deny = async () =>
        (
          await c.query(`SELECT * FROM gate_refuse($1,$2,$3,'MH12XY0017','DENIED',now())`, [
            id,
            ID.gateA,
            ID.deviceA,
          ])
        ).rows[0];
      expect(await deny()).toMatchObject({ out_status: 'accepted' });
      expect(await deny()).toMatchObject({ out_status: 'duplicate' });
      await c.query('RESET ROLE');
      const e = await c.query(
        `SELECT result, reason_code FROM gate_event WHERE client_event_id = $1`,
        [id],
      );
      expect(e.rows).toEqual([{ result: 'DENIED', reason_code: 'BLOCKLISTED' }]);
    });
  });

  it('a denial for a plate that is not on the blocklist is refused; a turn-away is recorded', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const refuse = async (kind: string) =>
        (
          await c.query(`SELECT * FROM gate_refuse($1,$2,$3,'MH12XY0018',$4,now())`, [
            randomUUID(),
            ID.gateA,
            ID.deviceA,
            kind,
          ])
        ).rows[0];
      expect((await refuse('DENIED')).out_status).toBe('rejected_basis');
      expect((await refuse('TURNED_AWAY')).out_status).toBe('accepted');
      await c.query('SAVEPOINT s');
      await expect(refuse('ALLOWED')).rejects.toThrow(/invalid kind/);
      await c.query('ROLLBACK TO SAVEPOINT s');
    });
  });
});

describe('limits are enforced by the database as a floor', () => {
  it('WARN mode admits over the company limit, flagged', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0020');
      await c.query(`UPDATE company SET bay_limit = 0 WHERE id = $1`, [ID.companyA1]);
      await as(GUARD);
      const r = await commit(c, {
        plate: 'MH12XY0020',
        kind: 'VEHICLE',
        basis: vid,
        reason: 'REG_OVER_LIMIT_WARN',
      });
      expect(r.out_status).toBe('accepted_flagged');
    });
  });

  it('BLOCK mode refuses over the company limit', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0021');
      await c.query(`UPDATE company SET bay_limit = 0 WHERE id = $1`, [ID.companyA1]);
      await c.query(`UPDATE building SET quota_mode = 'BLOCK' WHERE id = $1`, [ID.buildingA]);
      await as(GUARD);
      expect(
        (await commit(c, { plate: 'MH12XY0021', kind: 'VEHICLE', basis: vid })).out_status,
      ).toBe('rejected_over_limit');
    });
  });

  it('the caller cannot clear the flag when the building is full', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0022');
      await c.query(`UPDATE building SET total_bays = 1 WHERE id = $1`, [ID.buildingA]);
      await c.query(`UPDATE building_occupancy SET inside_total = 1 WHERE building_id = $1`, [
        ID.buildingA,
      ]);
      await as(GUARD);
      const r = await commit(c, {
        plate: 'MH12XY0022',
        kind: 'VEHICLE',
        basis: vid,
        flagged: false,
      });
      expect(r).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
    });
  });

  it('a building with total bays 0 is never full', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12XY0023');
      await c.query(`UPDATE building SET total_bays = 0, quota_mode = 'BLOCK' WHERE id = $1`, [
        ID.buildingA,
      ]);
      await c.query(`UPDATE building_occupancy SET inside_total = 500 WHERE building_id = $1`, [
        ID.buildingA,
      ]);
      await as(GUARD);
      expect(
        (await commit(c, { plate: 'MH12XY0023', kind: 'VEHICLE', basis: vid })).out_status,
      ).toBe('accepted');
    });
  });
});

describe('approved requests and passes', () => {
  async function approvedRequest(c: pg.PoolClient, plate: string, over = '') {
    const { rows } = await c.query(
      `INSERT INTO access_request (building_id, company_id, plate_norm, status, deadline_at, hard_deadline_at, admit_until, decided_at)
       VALUES ($1,$2,$3,'APPROVED', now() + interval '1 hour', now() + interval '2 hours', now() + interval '3 hours', now()) RETURNING id`,
      [ID.buildingA, ID.companyA1, plate],
    );
    if (over) await c.query(`UPDATE access_request SET ${over} WHERE id = $1`, [rows[0].id]);
    return rows[0].id as string;
  }

  it('an approved request admits once, then is used up', async () => {
    await scenario(async (c, as) => {
      await c.query(`UPDATE building SET total_bays = 5 WHERE id = $1`, [ID.buildingA]);
      const rid = await approvedRequest(c, 'MH12RQ0001');
      await as(GUARD);
      const before = await counts(c);
      const go = () =>
        commit(c, { plate: 'MH12RQ0001', reason: 'APPROVED_REQUEST', kind: 'REQUEST', basis: rid });
      expect((await go()).out_status).toBe('accepted');
      // A visitor uses the building's bays but not the company's.
      expect(await counts(c)).toEqual({ building: before.building + 1, company: before.company });
      await commit(c, { plate: 'MH12RQ0001', dir: 'OUT', reason: 'EXIT' });
      expect((await go()).out_status).toBe('rejected_basis');
      await c.query('RESET ROLE');
      const used = await c.query(
        `SELECT consumed_at IS NOT NULL AS used FROM access_request WHERE id = $1`,
        [rid],
      );
      expect(used.rows[0].used).toBe(true);
    });
  });

  it('a request is refused for another plate, after admit_until, or when revoked', async () => {
    await scenario(async (c, as) => {
      const rid = await approvedRequest(c, 'MH12RQ0002');
      const late = await approvedRequest(
        c,
        'MH12RQ0003',
        `admit_until = now() - interval '1 minute'`,
      );
      const revoked = await approvedRequest(c, 'MH12RQ0004', `status = 'REVOKED'`);
      await as(GUARD);
      const go = (plate: string, basis: string) =>
        commit(c, { plate, reason: 'APPROVED_REQUEST', kind: 'REQUEST', basis }).then(
          (r) => r.out_status,
        );
      expect(await go('MH12RQ0099', rid)).toBe('rejected_basis');
      expect(await go('MH12RQ0003', late)).toBe('rejected_basis');
      expect(await go('MH12RQ0004', revoked)).toBe('rejected_basis');
    });
  });

  it('an approval is never blocked by the quota, only flagged when the building is full', async () => {
    await scenario(async (c, as) => {
      await c.query(`UPDATE building SET total_bays = 1, quota_mode = 'BLOCK' WHERE id = $1`, [
        ID.buildingA,
      ]);
      await c.query(`UPDATE building_occupancy SET inside_total = 1 WHERE building_id = $1`, [
        ID.buildingA,
      ]);
      const rid = await approvedRequest(c, 'MH12RQ0005');
      await as(GUARD);
      const r = await commit(c, {
        plate: 'MH12RQ0005',
        reason: 'APPROVED_REQUEST',
        kind: 'REQUEST',
        basis: rid,
      });
      expect(r).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
    });
  });

  it('a pass binds to the first plate, counts its entries, and then refuses another plate', async () => {
    await scenario(async (c, as) => {
      const { rows } = await c.query(
        `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, valid_from, valid_to, max_entries)
         VALUES ($1,$2,'Asha','c1','t1', now() - interval '1 hour', now() + interval '5 hours', 2) RETURNING id`,
        [ID.buildingA, ID.companyA1],
      );
      const pid = rows[0].id as string;
      await as(GUARD);
      const go = (plate: string) =>
        commit(c, { plate, reason: 'PASS_VALID', kind: 'PASS', basis: pid }).then(
          (r) => r.out_status,
        );
      expect(await go('MH12PS0001')).toBe('accepted');
      await commit(c, { plate: 'MH12PS0001', dir: 'OUT', reason: 'EXIT' });
      expect(await go('MH12PS0002')).toBe('rejected_basis'); // bound to the first plate
      expect(await go('MH12PS0001')).toBe('accepted'); // second and last entry
      await commit(c, { plate: 'MH12PS0001', dir: 'OUT', reason: 'EXIT' });
      expect(await go('MH12PS0001')).toBe('rejected_basis'); // used up
      await c.query('RESET ROLE');
      const p = await c.query(
        `SELECT status, entries_used, plate_norm FROM visitor_pass WHERE id = $1`,
        [pid],
      );
      expect(p.rows).toEqual([{ status: 'USED', entries_used: 2, plate_norm: 'MH12PS0001' }]);
    });
  });

  it('a pass of a suspended company, or outside its window, is refused', async () => {
    await scenario(async (c, as) => {
      const make = async (code: string, from: string, to: string, company = ID.companyA1) =>
        (
          await c.query(
            `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, valid_from, valid_to)
             VALUES ($1,$2,'Ravi',$3,$3, ${from}, ${to}) RETURNING id`,
            [ID.buildingA, company, code],
          )
        ).rows[0].id as string;
      const future = await make('f', `now() + interval '1 hour'`, `now() + interval '2 hours'`);
      const past = await make('p', `now() - interval '3 hours'`, `now() - interval '1 hour'`);
      const suspended = await make(
        's',
        `now() - interval '1 hour'`,
        `now() + interval '2 hours'`,
        ID.companyA2,
      );
      await c.query(`UPDATE company SET status = 'SUSPENDED' WHERE id = $1`, [ID.companyA2]);
      await as(GUARD);
      for (const [i, pid] of [future, past, suspended].entries()) {
        const r = await commit(c, {
          plate: `MH12PS010${i}`,
          reason: 'PASS_VALID',
          kind: 'PASS',
          basis: pid,
        });
        expect(r.out_status).toBe('rejected_basis');
      }
    });
  });
});

describe('offline events', () => {
  it('records an offline entry whose basis went stale as flagged, and uses no company bay for it', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12OF0001');
      await c.query(`UPDATE vehicle SET active = false WHERE id = $1`, [vid]);
      await c.query(
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1, 'MH12OF0002')`,
        [ID.buildingA],
      );
      await as(GUARD);
      const before = await counts(c);
      const stale = await commit(c, {
        plate: 'MH12OF0001',
        kind: 'VEHICLE',
        basis: vid,
        offline: true,
      });
      const blocked = await commit(c, {
        plate: 'MH12OF0002',
        reason: 'UNKNOWN_FLAG',
        offline: true,
      });
      expect(stale).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      expect(blocked).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      // Reality is recorded: both cars are inside and count towards the building, not the company.
      expect(await counts(c)).toEqual({ building: before.building + 2, company: before.company });
      await c.query('RESET ROLE');
      const e = await c.query(`SELECT vehicle_id, company_counted FROM gate_event WHERE id = $1`, [
        stale.out_event_id,
      ]);
      // The log still says whose car it is.
      expect(e.rows).toEqual([{ vehicle_id: vid, company_counted: false }]);
    });
  });

  it('rejects an event older than 72 hours and lists it; rejects one from the future', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const old = await commit(c, {
        plate: 'MH12OF0003',
        at: new Date(Date.now() - 73 * 3600_000),
        offline: true,
      });
      expect(old.out_status).toBe('rejected_old');
      const fresh = await commit(c, {
        plate: 'MH12OF0004',
        dir: 'OUT',
        reason: 'EXIT',
        at: new Date(Date.now() - 71 * 3600_000),
        offline: true,
      });
      expect(fresh.out_status).toMatch(/accepted/);
      expect((await commit(c, { plate: 'MH12OF0005', at: NOW_PLUS(1) })).out_status).toBe(
        'rejected_future',
      );
      await as(MANAGER);
      const i = await c.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = 'MH12OF0003'`);
      expect(i.rows).toEqual([{ kind: 'TOO_OLD' }]);
    });
  });

  it('lists a duplicate entry from a device that was offline', async () => {
    await scenario(async (c, as) => {
      const vid = await addVehicle(c, 'MH12OF0006');
      await as(GUARD);
      await commit(c, { plate: 'MH12OF0006', kind: 'VEHICLE', basis: vid });
      const dup = await commit(c, {
        plate: 'MH12OF0006',
        kind: 'VEHICLE',
        basis: vid,
        offline: true,
      });
      // Recorded, because it may be the only trace of a car that left unseen; the building still counts it once.
      expect(dup.out_status).toBe('accepted_flagged');
      const n = await c.query(`SELECT 1 FROM vehicle_inside WHERE plate_norm = 'MH12OF0006'`);
      expect(n.rowCount).toBe(1);
      await as(MANAGER);
      const i = await c.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = 'MH12OF0006'`);
      expect(i.rows).toEqual([{ kind: 'DUPLICATE_IN' }]);
    });
  });

  it('an offline override leaves a sync issue for the manager', async () => {
    await scenario(async (c, as) => {
      await c.query(
        `INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1, 'MH12OF0010')`,
        [ID.buildingA],
      );
      await as(GUARD);
      await commit(c, { plate: 'MH12OF0010', reason: 'UNKNOWN_FLAG', offline: true });
      await as(MANAGER);
      const i = await c.query(
        `SELECT kind, detail->>'why' AS why FROM gate_sync_issue WHERE plate_norm = 'MH12OF0010'`,
      );
      expect(i.rows).toEqual([{ kind: 'OFFLINE_OVERRIDE', why: 'rejected_blocklisted' }]);
    });
  });

  it('only a registered, active gate device may replay offline events', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      const noDevice = await commit(c, {
        plate: 'MH12OF0011',
        reason: 'UNKNOWN_FLAG',
        offline: true,
        device: null,
      });
      expect(noDevice.out_status).toBe('rejected_device');
      await c.query('RESET ROLE');
      await c.query(`UPDATE guard_device SET revoked_at = now() WHERE id = $1`, [ID.deviceA]);
      await as(GUARD);
      const revoked = await commit(c, {
        plate: 'MH12OF0012',
        reason: 'UNKNOWN_FLAG',
        offline: true,
      });
      expect(revoked.out_status).toBe('rejected_device');
    });
  });

  it('only a manager sees sync issues, resolves them through the function, and the resolver is stamped', async () => {
    await scenario(async (c, as) => {
      await as(GUARD);
      await commit(c, { plate: 'MH12OF0007', dir: 'OUT', reason: 'EXIT' });
      expect((await c.query(`SELECT 1 FROM gate_sync_issue`)).rowCount).toBe(0);
      await c.query('SAVEPOINT s');
      await expect(c.query(`SELECT resolve_sync_issue(gen_random_uuid())`)).rejects.toThrow(
        /forbidden/,
      );
      await c.query('ROLLBACK TO SAVEPOINT s');

      await as(MANAGER);
      // The column cannot be written directly, so it cannot be forged.
      await c.query('SAVEPOINT s');
      await expect(
        c.query(`UPDATE gate_sync_issue SET resolved_at = now(), resolved_by = $1`, [ID.guardA]),
      ).rejects.toThrow(/permission denied/);
      await c.query('ROLLBACK TO SAVEPOINT s');

      const { rows } = await c.query(
        `SELECT id FROM gate_sync_issue WHERE plate_norm = 'MH12OF0007'`,
      );
      const id = rows[0].id;
      expect((await c.query(`SELECT resolve_sync_issue($1) AS ok`, [id])).rows[0].ok).toBe(true);
      expect((await c.query(`SELECT resolve_sync_issue($1) AS ok`, [id])).rows[0].ok).toBe(false);
      const r = await c.query(`SELECT resolved_by FROM gate_sync_issue WHERE id = $1`, [id]);
      expect(r.rows).toEqual([{ resolved_by: ID.mgrA }]);
      await c.query('RESET ROLE');
      const a = await c.query(
        `SELECT actor_id FROM audit_log WHERE action = 'gate.sync_issue.resolved' AND subject_id = $1`,
        [id],
      );
      expect(a.rows).toEqual([{ actor_id: ID.mgrA }]);
    });
  });
});

describe('two gates racing for the last bay', () => {
  it('admit exactly one in BLOCK mode', async () => {
    // Real commits on two connections, so setup and cleanup are done by hand.
    const v1 = randomUUID();
    const v2 = randomUUID();
    await admin.query(`UPDATE building SET total_bays = 1, quota_mode = 'BLOCK' WHERE id = $1`, [
      ID.buildingA,
    ]);
    await admin.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
      ID.buildingA,
    ]);
    await admin.query(`UPDATE company SET bay_limit = 10 WHERE id IN ($1,$2)`, [
      ID.companyA1,
      ID.companyA2,
    ]);
    await admin.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
    await admin.query(
      `INSERT INTO vehicle (id, building_id, company_id, plate_norm) VALUES ($1,$2,$3,'MH12RC0001'),($4,$2,$5,'MH12RC0002')`,
      [v1, ID.buildingA, ID.companyA1, v2, ID.companyA2],
    );
    try {
      const attempt = async (plate: string, vid: string) => {
        const c = await app.connect();
        try {
          await c.query('BEGIN');
          await setContext(c, GUARD);
          const r = await commit(c, { plate, kind: 'VEHICLE', basis: vid });
          await new Promise((res) => setTimeout(res, 150)); // hold the locks so the other one has to wait
          await c.query('COMMIT');
          return r.out_status;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        } finally {
          c.release();
        }
      };
      const results = await Promise.all([attempt('MH12RC0001', v1), attempt('MH12RC0002', v2)]);
      expect(results.sort()).toEqual(['accepted', 'rejected_over_limit']);
      const b = await admin.query(
        `SELECT inside_total FROM building_occupancy WHERE building_id = $1`,
        [ID.buildingA],
      );
      expect(b.rows[0].inside_total).toBe(1);
    } finally {
      await admin.query(`DELETE FROM gate_event WHERE plate_norm IN ('MH12RC0001','MH12RC0002')`);
      await admin.query(`DELETE FROM vehicle WHERE id IN ($1,$2)`, [v1, v2]);
      await admin.query(`UPDATE building SET total_bays = 0, quota_mode = 'WARN' WHERE id = $1`, [
        ID.buildingA,
      ]);
      await admin.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
        ID.buildingA,
      ]);
      await admin.query(
        `UPDATE company_occupancy SET inside_count = 0 WHERE company_id IN ($1,$2)`,
        [ID.companyA1, ID.companyA2],
      );
    }
  });
});
