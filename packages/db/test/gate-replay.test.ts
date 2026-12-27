import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env, type Ctx } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/**
 * Offline events reach the server late and in any order. Whoever is inside must still be right: the movement with the
 * latest time decides, and an event that arrives after a later one only completes the log.
 */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 4 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 4 });
const GUARD: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const MIN = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);

async function setContext(c: pg.PoolClient, ctx: Ctx) {
  await c.query(
    `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
            set_config('app.company_id','',true), set_config('app.role',$3,true)`,
    [ctx.userId ?? '', ctx.buildingId ?? '', ctx.role ?? ''],
  );
}

/** Setup and checks run as the superuser; the gate function itself always runs as the web role. Rolled back at the end. */
async function scenario(fn: (c: pg.PoolClient) => Promise<void>) {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await setContext(c, GUARD);
    await c.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
    await c.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
      ID.buildingA,
    ]);
    await c.query(`UPDATE company_occupancy SET inside_count = 0 WHERE building_id = $1`, [
      ID.buildingA,
    ]);
    await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

interface Movement {
  id?: string;
  dir: 'IN' | 'OUT';
  plate: string;
  at: Date;
  offline?: boolean;
  reason?: string;
  kind?: 'VEHICLE' | 'PASS' | 'REQUEST' | null;
  basis?: string | null;
  flagged?: boolean;
  uncertain?: boolean;
  device?: string;
}
async function commit(c: pg.PoolClient, m: Movement) {
  await c.query('SET LOCAL ROLE app_rw');
  const { rows } = await c.query(
    `SELECT * FROM gate_commit($1,$2,$3,$4::gate_direction,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      m.id ?? randomUUID(),
      ID.gateA,
      m.device ?? ID.deviceA,
      m.dir,
      m.plate,
      m.dir === 'OUT' ? 'EXIT' : (m.reason ?? 'UNKNOWN_FLAG'),
      m.flagged ?? false,
      m.kind ?? null,
      m.basis ?? null,
      m.at,
      m.offline ?? true,
      m.uncertain ?? false,
    ],
  );
  await c.query('RESET ROLE');
  return rows[0] as { out_status: string; out_event_id: string | null; out_flagged: boolean };
}

async function addVehicle(c: pg.PoolClient, plate: string, company: string = ID.companyA1) {
  const { rows } = await c.query(
    `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,$3) RETURNING id`,
    [ID.buildingA, company, plate],
  );
  return rows[0].id as string;
}
async function addPass(c: pg.PoolClient, entries: number, plate: string | null = null) {
  const code = randomUUID();
  const { rows } = await c.query(
    `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, created_at, valid_from, valid_to, max_entries, plate_norm)
     VALUES ($1,$2,'Asha',$3,$3, now() - interval '21 hours', now() - interval '21 hours', now() + interval '5 hours', $4, $5) RETURNING id`,
    [ID.buildingA, ID.companyA1, code, entries, plate],
  );
  return rows[0].id as string;
}
async function state(c: pg.PoolClient) {
  const inside = await c.query(
    `SELECT plate_norm AS plate, since, company_id, company_counted FROM vehicle_inside WHERE building_id = $1 ORDER BY 1`,
    [ID.buildingA],
  );
  const b = await c.query(`SELECT inside_total AS n FROM building_occupancy WHERE building_id=$1`, [
    ID.buildingA,
  ]);
  const k = await c.query(
    `SELECT company_id, inside_count AS n FROM company_occupancy WHERE building_id=$1 ORDER BY 1`,
    [ID.buildingA],
  );
  return {
    inside: inside.rows as {
      plate: string;
      since: Date;
      company_id: string | null;
      company_counted: boolean;
    }[],
    building: b.rows[0].n as number,
    companies: Object.fromEntries(k.rows.map((r) => [r.company_id, r.n])) as Record<string, number>,
  };
}
/** What the manager still has to look at. */
const issues = async (c: pg.PoolClient, plate: string) =>
  (
    await c.query(
      `SELECT kind FROM gate_sync_issue WHERE plate_norm=$1 AND resolved_at IS NULL ORDER BY kind`,
      [plate],
    )
  ).rows.map((r) => r.kind as string);
const event = async (c: pg.PoolClient, id: string | null) =>
  (await c.query(`SELECT * FROM gate_event WHERE id=$1`, [id])).rows[0];

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await app.end();
});

describe('an event that arrives after a later one', () => {
  it('a late exit does not remove a car that left and came back since', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0001';
      const car = { plate, kind: 'VEHICLE' as const, basis: await addVehicle(c, plate) };
      const vin = { ...car, dir: 'IN' as const, reason: 'REG_ACTIVE_OK' };
      await commit(c, { ...vin, at: ago(100) });
      await commit(c, { plate, dir: 'OUT', at: ago(50) });
      await commit(c, { ...vin, at: ago(40) });
      const late = await commit(c, { plate, dir: 'OUT', at: ago(70) });
      expect(late.out_status).toBe('accepted_flagged');
      const s = await state(c);
      expect(s.inside).toMatchObject([{ plate, company_counted: true, since: expect.any(Date) }]);
      expect(s.building).toBe(1);
      expect(s.companies[ID.companyA1]).toBe(1);
      // Two exits in a row: the log keeps both and the manager is told.
      expect(await issues(c, plate)).toEqual(['OUT_WITHOUT_IN']);
      expect(await event(c, late.out_event_id)).toMatchObject({
        direction: 'OUT',
        company_id: ID.companyA1,
      });
    });
  });

  it('a late entry of a car that already left does not put it back inside', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0002';
      const basis = await addVehicle(c, plate);
      await commit(c, { plate, dir: 'OUT', at: ago(30) });
      const late = await commit(c, {
        plate,
        dir: 'IN',
        at: ago(90),
        kind: 'VEHICLE',
        basis,
        reason: 'REG_ACTIVE_OK',
      });
      expect(late).toMatchObject({ out_status: 'accepted', out_flagged: false });
      expect(await state(c)).toMatchObject({ inside: [], building: 0 });
      expect((await state(c)).companies[ID.companyA1]).toBe(0);
      expect(await event(c, late.out_event_id)).toMatchObject({
        vehicle_id: basis,
        company_id: ID.companyA1,
      });
      // The exit had left an issue when it came first. Its entry is here now, so nobody has to look at it.
      expect(await issues(c, plate)).toEqual([]);
      const closed = await c.query(
        `SELECT i.id, i.resolved_by, a.actor_kind::text, a.detail FROM gate_sync_issue i
           JOIN audit_log a ON a.subject_id = i.id AND a.action = 'gate.sync_issue.resolved' WHERE i.plate_norm=$1`,
        [plate],
      );
      expect(closed.rows).toMatchObject([
        { resolved_by: null, actor_kind: 'SYSTEM', detail: { completed_by: late.out_event_id } },
      ]);
    });
  });

  it('a pair that fits in front of a later stay changes nothing and needs nobody', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0003';
      const v = {
        plate,
        dir: 'IN' as const,
        kind: 'VEHICLE' as const,
        basis: await addVehicle(c, plate),
        reason: 'REG_ACTIVE_OK',
      };
      await commit(c, { ...v, at: ago(300) });
      await commit(c, { plate, dir: 'OUT', at: ago(200) });
      await commit(c, { ...v, at: ago(10) });
      const before = await state(c);
      const a = await commit(c, { ...v, at: ago(150) });
      const b = await commit(c, { plate, dir: 'OUT', at: ago(100) });
      expect(b.out_status).toBe('accepted');
      expect(await state(c)).toEqual(before);
      // For a moment there were two entries without an exit between them, until the exit arrived.
      expect(a.out_status).toBe('accepted_flagged');
      expect(await issues(c, plate)).toEqual([]);
    });
  });

  it('a second entry without an exit is kept, so the exit in between cannot empty the bay', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0004';
      const v = {
        plate,
        dir: 'IN' as const,
        kind: 'VEHICLE' as const,
        basis: await addVehicle(c, plate),
        reason: 'REG_ACTIVE_OK',
      };
      await commit(c, { ...v, at: ago(100) });
      const again = await commit(c, { ...v, at: ago(20) }); // phone A, offline
      expect(again.out_status).toBe('accepted_flagged');
      expect(await issues(c, plate)).toEqual(['DUPLICATE_IN']);
      expect(await state(c)).toMatchObject({ building: 1 });
      const out = await commit(c, { plate, dir: 'OUT', at: ago(60) }); // phone B, offline, later still
      expect(out.out_status).toBe('accepted');
      const s = await state(c);
      expect(s).toMatchObject({ inside: [{ plate }], building: 1 });
      expect(s.companies[ID.companyA1]).toBe(1);
      expect(s.inside[0]!.since.getTime()).toBeLessThan(ago(19).getTime());
      expect(s.inside[0]!.since.getTime()).toBeGreaterThan(ago(21).getTime());
    });
  });

  it('a second entry for another company moves the bay, and the building counts the car once', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0005';
      const basis = await addVehicle(c, plate, ID.companyA2);
      await commit(c, { plate, dir: 'IN', at: ago(100), kind: 'VEHICLE', basis });
      const old = await state(c);
      expect(old.companies[ID.companyA2]).toBe(1);
      const pass = await addPass(c, 1);
      await commit(c, { plate, dir: 'IN', at: ago(20), kind: 'PASS', basis: pass, reason: 'PASS_VALID' }); // prettier-ignore
      const s = await state(c);
      expect(s.building).toBe(1);
      expect(s.companies[ID.companyA2]).toBe(0);
      expect(s.inside).toMatchObject([{ company_id: ID.companyA1, company_counted: false }]);
    });
  });

  it('at the same instant the exit counts last, whichever arrives first', async () => {
    for (const order of [
      ['IN', 'OUT'],
      ['OUT', 'IN'],
    ] as const)
      await scenario(async (c) => {
        const at = ago(15);
        for (const dir of order) await commit(c, { plate: 'MH12RP0006', dir, at });
        expect(await state(c)).toMatchObject({ inside: [], building: 0 });
      });
  });

  it('a refusal in the log is not a movement', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0007';
      await c.query('SET LOCAL ROLE app_rw');
      await c.query(`SELECT * FROM gate_refuse($1,$2,$3,$4,'TURNED_AWAY',$5)`, [
        randomUUID(),
        ID.gateA,
        ID.deviceA,
        plate,
        ago(5),
      ]);
      await c.query('RESET ROLE');
      await commit(c, { plate, dir: 'IN', at: ago(30) });
      expect(await state(c)).toMatchObject({ inside: [{ plate }], building: 1 });
      expect(await issues(c, plate)).toEqual(['OFFLINE_OVERRIDE']);
    });
  });
});

describe('several phones at the same moment', () => {
  it('the last movement in the log says who is inside, whoever got the lock first', async () => {
    const plate = 'MH12RP0070';
    const pool = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 6 });
    await admin.query(`UPDATE building SET unknown_policy='ADMIT_AND_FLAG' WHERE id=$1`, [
      ID.buildingA,
    ]);
    const recount = () =>
      admin.query(
        `UPDATE building_occupancy SET inside_total = (SELECT count(*) FROM vehicle_inside WHERE building_id=$1) WHERE building_id=$1`,
        [ID.buildingA],
      );
    await recount(); // the fixture's own cars are not counted
    const send = async (n: number) => {
      const c = await pool.connect();
      try {
        const at = new Date(); // stamped before it waits, as a web process would
        const offline = n % 3 === 0;
        await c.query('BEGIN');
        await setContext(c, GUARD);
        await c.query(
          `SELECT * FROM gate_commit($1,$2,$3,$4::gate_direction,$5,$6,false,NULL,NULL,$7,$8)`,
          [
            randomUUID(),
            ID.gateA,
            ID.deviceA,
            n % 2 ? 'OUT' : 'IN',
            plate,
            n % 2 ? 'EXIT' : 'UNKNOWN_FLAG',
            offline ? new Date(at.getTime() - (n % 7)) : at,
            offline,
          ],
        );
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };
    try {
      for (let round = 0; round < 15; round++) {
        await Promise.all(Array.from({ length: 6 }, (_, i) => send(round * 6 + i)));
        const { rows } = await admin.query(
          `SELECT (SELECT direction = 'IN' FROM gate_event WHERE plate_norm=$1 AND result IN ('ALLOWED','ALLOWED_FLAGGED')
                    ORDER BY occurred_at DESC, direction DESC, client_event_id DESC LIMIT 1) AS last_in,
                  EXISTS (SELECT 1 FROM vehicle_inside WHERE plate_norm=$1) AS inside,
                  (SELECT inside_total FROM building_occupancy WHERE building_id=$2)
                    = (SELECT count(*) FROM vehicle_inside WHERE building_id=$2) AS counted`,
          [plate, ID.buildingA],
        );
        expect(rows[0], `round ${round}`).toEqual({
          last_in: rows[0].inside,
          inside: rows[0].inside,
          counted: true,
        });
      }
    } finally {
      await pool.end();
      await admin.query(`UPDATE building SET unknown_policy='REQUIRE_APPROVAL' WHERE id=$1`, [
        ID.buildingA,
      ]);
      await admin.query(`DELETE FROM gate_event WHERE plate_norm=$1`, [plate]); // takes the stay with it
      await admin.query(`DELETE FROM gate_sync_issue WHERE plate_norm=$1`, [plate]);
      await recount();
    }
  });
});

describe('an issue that resolves itself', () => {
  it('stays open while its event still has no partner on the other side', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0012';
      await c.query(`UPDATE building SET unknown_policy='ADMIT_AND_FLAG' WHERE id=$1`, [
        ID.buildingA,
      ]);
      await commit(c, { plate, dir: 'IN', at: ago(90) });
      await commit(c, { plate, dir: 'IN', at: ago(80) }); // two entries
      await commit(c, { plate, dir: 'IN', at: ago(60) }); // and a third
      expect(await issues(c, plate)).toEqual(['DUPLICATE_IN', 'DUPLICATE_IN']);
      await commit(c, { plate, dir: 'OUT', at: ago(70) }); // completes the third, not the second
      expect(await issues(c, plate)).toEqual(['DUPLICATE_IN']);
      await commit(c, { plate, dir: 'OUT', at: ago(85) });
      expect(await issues(c, plate)).toEqual([]);
    });
  });

  it('cannot be asked for by the web app itself', async () => {
    await scenario(async (c) => {
      const r = await commit(c, { plate: 'MH12RP0015', dir: 'OUT', at: ago(10) });
      await c.query('SET LOCAL ROLE app_rw');
      await expect(c.query(`SELECT gate_close_paired($1, true)`, [r.out_event_id])).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('leaves the issues of other cars, other kinds and other buildings alone', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0013';
      await c.query(`INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,$2)`, [
        ID.buildingA,
        plate,
      ]);
      const id = randomUUID();
      await commit(c, { id, plate, dir: 'OUT', at: ago(10) });
      await commit(c, { plate: 'MH12RP0014', dir: 'OUT', at: ago(10) });
      await c.query(
        `INSERT INTO gate_sync_issue (building_id, kind, plate_norm, detail) VALUES ($1,'OUT_WITHOUT_IN',$2, jsonb_build_object('client_event_id', $3::text))`,
        [ID.buildingB, plate, id],
      );
      await commit(c, { plate, dir: 'IN', at: ago(20) });
      const { rows } = await c.query(
        `SELECT building_id, kind FROM gate_sync_issue WHERE plate_norm=$1 AND resolved_at IS NULL ORDER BY kind`,
        [plate],
      );
      expect(rows).toEqual([
        { building_id: ID.buildingA, kind: 'OFFLINE_OVERRIDE' },
        { building_id: ID.buildingB, kind: 'OUT_WITHOUT_IN' },
      ]);
      expect(await issues(c, 'MH12RP0014')).toEqual(['OUT_WITHOUT_IN']);
    });
  });
});

describe('online events', () => {
  const log = async (c: pg.PoolClient, plate: string) =>
    (
      await c.query(`SELECT direction FROM gate_event WHERE plate_norm=$1 ORDER BY occurred_at`, [
        plate,
      ])
    ).rows.map((x) => x.direction as string);

  it('are logged in the order they were handled, whatever time the web process gave them', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0008';
      const v = {
        plate,
        dir: 'IN' as const,
        kind: 'VEHICLE' as const,
        basis: await addVehicle(c, plate),
        reason: 'REG_ACTIVE_OK',
        offline: false,
      };
      await commit(c, { ...v, at: ago(0.1) });
      // The exit was stamped later but got the lock first; the entry that waited still comes after it.
      await commit(c, { plate, dir: 'OUT', at: new Date(), offline: false });
      await commit(c, { ...v, at: ago(0.05) });
      expect(await log(c, plate)).toEqual(['IN', 'OUT', 'IN']);
      // So a late exit from before does not take the car away.
      await commit(c, { plate, dir: 'OUT', at: ago(1) });
      expect(await state(c)).toMatchObject({ inside: [{ plate }], building: 1 });
    });
  });

  it('come after everything already known about the car, even when the clock is set back', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0009';
      await commit(c, { plate, dir: 'IN', at: ago(5) });
      await c.query(
        `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, occurred_at)
         VALUES ($1,$2,$3,$4,'IN','ALLOWED','UNKNOWN_FLAG', now() + interval '2 minutes')`,
        [randomUUID(), ID.buildingA, ID.gateA, plate],
      );
      await commit(c, { plate, dir: 'OUT', at: new Date(), offline: false });
      expect((await log(c, plate)).at(-1)).toBe('OUT');
    });
  });
});

describe('a stay that was closed automatically', () => {
  const autoClose = async (c: pg.PoolClient, plate: string, at: Date) => {
    await c.query(`DELETE FROM vehicle_inside WHERE plate_norm=$1`, [plate]);
    await c.query(
      `UPDATE building_occupancy SET inside_total = inside_total - 1 WHERE building_id=$1`,
      [ID.buildingA],
    );
    await c.query(
      `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, occurred_at)
       VALUES ($1,$2,$3,$4,'OUT','AUTO_CLOSED','AUTO_CLOSE',$5)`,
      [randomUUID(), ID.buildingA, ID.gateA, plate, at],
    );
  };

  it('takes its real exit without an issue, and a real return inside the closed stay', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0010';
      await commit(c, { plate, dir: 'IN', at: ago(26 * 60) });
      await autoClose(c, plate, ago(60));
      const out = await commit(c, { plate, dir: 'OUT', at: ago(20 * 60) });
      expect(out).toMatchObject({ out_status: 'accepted', out_flagged: false });
      expect(await state(c)).toMatchObject({ inside: [], building: 0 });
      // It came back two hours ago. The automatic close was a guess about the first stay, not an exit from this one.
      await commit(c, { plate, dir: 'IN', at: ago(120) });
      expect(await state(c)).toMatchObject({ inside: [{ plate }], building: 1 });
    });
  });

  it('an exit after the automatic close is an exit with no entry, as before', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0011';
      await commit(c, { plate, dir: 'IN', at: ago(26 * 60) });
      await autoClose(c, plate, ago(60));
      const out = await commit(c, { plate, dir: 'OUT', at: ago(10) });
      expect(out.out_status).toBe('accepted_flagged');
      expect(await issues(c, plate)).toContain('OUT_WITHOUT_IN');
      expect(await state(c)).toMatchObject({ building: 0 });
    });
  });
});

describe('what a late entry uses up', () => {
  it('an approval, even when the car has already left', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0020';
      const { rows } = await c.query(
        `INSERT INTO access_request (building_id, company_id, plate_norm, status, deadline_at, hard_deadline_at, admit_until, decided_at)
         VALUES ($1,$2,$3,'APPROVED', now() + interval '1 hour', now() + interval '2 hours', now() + interval '3 hours', now() - interval '1 hour') RETURNING id`,
        [ID.buildingA, ID.companyA1, plate],
      );
      const id = rows[0].id as string;
      const entry = {
        plate,
        dir: 'IN' as const,
        kind: 'REQUEST' as const,
        basis: id,
        reason: 'APPROVED_REQUEST',
      };
      await commit(c, { plate, dir: 'OUT', at: ago(10) });
      expect((await commit(c, { ...entry, at: ago(30) })).out_status).toBe('accepted');
      expect((await state(c)).building).toBe(0);
      expect((await commit(c, { ...entry, at: new Date(), offline: false })).out_status).toBe(
        'rejected_basis',
      );
    });
  });

  it('one entry of a pass for each time it was used', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0021';
      const pass = await addPass(c, 3);
      const entry = {
        plate,
        dir: 'IN' as const,
        kind: 'PASS' as const,
        basis: pass,
        reason: 'PASS_VALID',
      };
      await commit(c, { ...entry, at: ago(10) });
      await commit(c, { plate, dir: 'OUT', at: ago(60) });
      await commit(c, { ...entry, at: ago(90) });
      const { rows } = await c.query(`SELECT entries_used, status FROM visitor_pass WHERE id=$1`, [
        pass,
      ]);
      expect(rows).toEqual([{ entries_used: 2, status: 'ACTIVE' }]);
      expect(await state(c)).toMatchObject({ inside: [{ plate }], building: 1 });
    });
  });
});

describe('an offline entry keeps who the car is and why it needed asking', () => {
  const cases = [
    ['over the limit', 'REG_OVER_LIMIT_ASK', true],
    ['inactive', 'REG_INACTIVE', false],
    ['expired', 'REG_EXPIRED', false],
    ['suspended', 'REG_INACTIVE', false],
    ['blocked', 'BLOCKLISTED', true],
  ] as const;
  it.each(cases)('%s', async (what, reason, counted) => {
    await scenario(async (c) => {
      const plate = 'MH12RP0030';
      const vehicle = await addVehicle(c, plate);
      await c.query(
        `UPDATE building SET quota_mode='BLOCK', unknown_policy='ADMIT_AND_FLAG' WHERE id=$1`,
        [ID.buildingA],
      );
      if (what === 'over the limit')
        await c.query(`UPDATE company SET bay_limit = 0 WHERE id=$1`, [ID.companyA1]);
      if (what === 'inactive')
        await c.query(`UPDATE vehicle SET active=false WHERE id=$1`, [vehicle]);
      if (what === 'expired')
        await c.query(`UPDATE vehicle SET valid_until = current_date - 3 WHERE id=$1`, [vehicle]);
      if (what === 'suspended')
        await c.query(`UPDATE company SET status='SUSPENDED' WHERE id=$1`, [ID.companyA1]);
      if (what === 'blocked')
        await c.query(`INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,$2)`, [
          ID.buildingA,
          plate,
        ]);
      const r = await commit(c, { plate, dir: 'IN', at: ago(5) });
      expect(r).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      expect(await event(c, r.out_event_id)).toMatchObject({
        vehicle_id: vehicle,
        company_id: ID.companyA1,
        company_counted: counted,
        reason_code: reason,
        result: 'ALLOWED_FLAGGED',
      });
      expect((await state(c)).companies[ID.companyA1]).toBe(counted ? 1 : 0);
      expect(await issues(c, plate)).toEqual(['OFFLINE_OVERRIDE']);
    });
  });

  it('online, the same cars are refused as before', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0031';
      const vehicle = await addVehicle(c, plate);
      await c.query(`UPDATE building SET quota_mode='BLOCK' WHERE id=$1`, [ID.buildingA]);
      await c.query(`UPDATE company SET bay_limit = 0 WHERE id=$1`, [ID.companyA1]);
      const r = await commit(c, {
        plate,
        dir: 'IN',
        at: new Date(),
        offline: false,
        kind: 'VEHICLE',
        basis: vehicle,
        reason: 'REG_ACTIVE_OK',
      });
      expect(r.out_status).toBe('rejected_over_limit');
      expect(await issues(c, plate)).toEqual([]);
    });
  });
});

describe('a phone clock that is ahead', () => {
  it('the entry is kept with the time it arrived, flagged, and listed', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0040';
      const basis = await addVehicle(c, plate);
      const r = await commit(c, {
        plate,
        dir: 'IN',
        at: ago(-120),
        kind: 'VEHICLE',
        basis,
        reason: 'REG_ACTIVE_OK',
      });
      expect(r.out_status).toBe('accepted_flagged');
      expect(await issues(c, plate)).toEqual(['CLOCK_WRONG']);
      const e = await event(c, r.out_event_id);
      expect(Math.abs(e.occurred_at.getTime() - Date.now())).toBeLessThan(60_000);
      // The exit behind it in the same queue still comes after it.
      await commit(c, { plate, dir: 'OUT', at: ago(-130) });
      expect(await state(c)).toMatchObject({ inside: [], building: 0 });
    });
  });

  it('a few minutes ahead is only trimmed to now', async () => {
    await scenario(async (c) => {
      const plate = 'MH12RP0041';
      const basis = await addVehicle(c, plate);
      const r = await commit(c, {
        plate,
        dir: 'IN',
        at: ago(-3),
        kind: 'VEHICLE',
        basis,
        reason: 'REG_ACTIVE_OK',
      });
      expect(r.out_status).toBe('accepted');
      expect(await issues(c, plate)).toEqual([]);
      expect((await event(c, r.out_event_id)).occurred_at.getTime()).toBeLessThan(
        Date.now() + 1000,
      );
    });
  });

  it('an online event from the future is still refused', async () => {
    await scenario(async (c) => {
      const r = await commit(c, { plate: 'MH12RP0042', dir: 'OUT', at: ago(-60), offline: false });
      expect(r.out_status).toBe('rejected_future');
    });
  });
});

describe('a time the phone cannot vouch for', () => {
  const known = async (c: pg.PoolClient, plate: string) => ({
    plate,
    kind: 'VEHICLE' as const,
    basis: await addVehicle(c, plate),
    reason: 'REG_ACTIVE_OK',
    uncertain: true,
  });

  it('is listed while it decides who is inside, and no longer when the car has left again', async () => {
    await scenario(async (c) => {
      const v = await known(c, 'MH12RP0060');
      const vin = await commit(c, { ...v, dir: 'IN', at: ago(60) });
      expect(vin.out_status).toBe('accepted_flagged');
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG']);
      // The exit of the same queue: the phone knows which came first, so the pair changes nothing for anybody.
      const out = await commit(c, { ...v, dir: 'OUT', at: ago(30) });
      expect(out.out_status).toBe('accepted');
      expect(await issues(c, v.plate)).toEqual([]);
      expect(await state(c)).toMatchObject({ inside: [], building: 0 });
      // A third movement decides again.
      await commit(c, { ...v, dir: 'IN', at: ago(10) });
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG']);
    });
  });

  it('is listed when it takes away a car another phone let in', async () => {
    await scenario(async (c) => {
      const v = await known(c, 'MH12RP0061');
      await commit(c, { ...v, dir: 'IN', at: ago(60), uncertain: false });
      const out = await commit(c, { ...v, dir: 'OUT', at: ago(30) });
      expect(out).toMatchObject({ out_status: 'accepted_flagged', out_flagged: true });
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG']);
    });
  });

  it('is not listed when it only fills a gap in the log', async () => {
    await scenario(async (c) => {
      const v = await known(c, 'MH12RP0062');
      await commit(c, { ...v, dir: 'OUT', at: ago(30), uncertain: false });
      const late = await commit(c, { ...v, dir: 'IN', at: ago(60) });
      expect(late).toMatchObject({ out_status: 'accepted', out_flagged: false });
      expect(await issues(c, v.plate)).toEqual([]);
    });
  });

  it('is listed when it has no partner, even far back', async () => {
    await scenario(async (c) => {
      const v = await known(c, 'MH12RP0063');
      await commit(c, { ...v, dir: 'OUT', at: ago(30), uncertain: false });
      await commit(c, { ...v, dir: 'OUT', at: ago(60) });
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG', 'OUT_WITHOUT_IN', 'OUT_WITHOUT_IN']);
      await commit(c, { ...v, dir: 'IN', at: ago(45) });
      // The pair is complete; the first exit still has nothing before it, and its time is still a guess.
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG', 'OUT_WITHOUT_IN']);
    });
  });

  it('a movement seen online settles it; one from another phone that was offline does not', async () => {
    await scenario(async (c) => {
      const other = randomUUID();
      await c.query(
        `INSERT INTO guard_device (id, building_id, label, key_hmac) VALUES ($1,$2,'Second phone','key-second')`,
        [other, ID.buildingA],
      );
      const a = await known(c, 'MH12RP0064');
      const b = await known(c, 'MH12RP0065');
      for (const v of [a, b]) await commit(c, { ...v, dir: 'IN', at: ago(60) });
      const seen = { dir: 'OUT' as const, uncertain: false, device: other };
      await commit(c, { ...a, ...seen, at: ago(20) });
      await commit(c, { ...b, ...seen, at: new Date(), offline: false });
      expect(await issues(c, a.plate)).toEqual(['CLOCK_WRONG']);
      expect(await issues(c, b.plate)).toEqual([]);
    });
  });

  it('says so once when the time is also in the future, and never for an online event', async () => {
    await scenario(async (c) => {
      const v = await known(c, 'MH12RP0066');
      await commit(c, { ...v, dir: 'IN', at: ago(-60) });
      expect(await issues(c, v.plate)).toEqual(['CLOCK_WRONG']);
      const w = await known(c, 'MH12RP0067');
      const r = await commit(c, { ...w, dir: 'IN', at: new Date(), offline: false });
      expect(r.out_status).toBe('accepted');
      expect(await issues(c, w.plate)).toEqual([]);
    });
  });
});

describe('sending the same event again', () => {
  it('lists one that is too old only once', async () => {
    await scenario(async (c) => {
      const m = { id: randomUUID(), plate: 'MH12RP0050', dir: 'OUT' as const, at: ago(80 * 60) };
      expect((await commit(c, m)).out_status).toBe('rejected_old');
      expect((await commit(c, m)).out_status).toBe('rejected_old');
      expect(await issues(c, m.plate)).toEqual(['TOO_OLD']);
    });
  });

  it('two syncs at once: the second is a duplicate, not a conflict', async () => {
    const plate = 'MH12RP0051';
    const id = randomUUID();
    const send = async (hold: number) => {
      const c = await app.connect();
      try {
        await c.query('BEGIN');
        await setContext(c, GUARD);
        const { rows } = await c.query(
          `SELECT * FROM gate_commit($1,$2,$3,'OUT',$4,'EXIT',false,NULL,NULL,now(),true)`,
          [id, ID.gateA, ID.deviceA, plate],
        );
        await new Promise((r) => setTimeout(r, hold)); // keep the locks, so the other one has to wait
        await c.query('COMMIT');
        return rows[0].out_status as string;
      } finally {
        c.release();
      }
    };
    try {
      const results = await Promise.all([send(200), send(200)]);
      expect(results.sort()).toEqual(['accepted_flagged', 'duplicate']);
      const n = await admin.query(`SELECT 1 FROM gate_sync_issue WHERE plate_norm=$1`, [plate]);
      expect(n.rowCount).toBe(1);
    } finally {
      await admin.query(`DELETE FROM gate_event WHERE plate_norm=$1`, [plate]);
      await admin.query(`DELETE FROM gate_sync_issue WHERE plate_norm=$1`, [plate]);
    }
  });
});

describe('any order of arrival ends the same', () => {
  /** A small seeded generator, so a failing run can be repeated. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RUNS = 25;

  it(`matches a replay in time order (${RUNS} random days)`, async () => {
    await scenario(async (c) => {
      const cars = [
        { plate: 'MH12RQ0001', v: await addVehicle(c, 'MH12RQ0001', ID.companyA1) },
        { plate: 'MH12RQ0002', v: await addVehicle(c, 'MH12RQ0002', ID.companyA1) },
        { plate: 'MH12RQ0003', v: await addVehicle(c, 'MH12RQ0003', ID.companyA2) },
        { plate: 'MH12RQ0004', v: null },
        { plate: 'MH12RQ0005', v: null, pass: await addPass(c, 40, 'MH12RQ0005') },
      ];
      await c.query(`UPDATE company SET bay_limit = 1 WHERE building_id=$1`, [ID.buildingA]);
      const used = async () =>
        (await c.query(`SELECT entries_used FROM visitor_pass WHERE plate_norm='MH12RQ0005'`))
          .rows[0].entries_used as number;

      for (let run = 1; run <= RUNS; run++) {
        const rnd = random(run);
        const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
        await c.query('SAVEPOINT day');
        await c.query(`UPDATE building SET quota_mode=$2, total_bays=$3 WHERE id=$1`, [
          ID.buildingA,
          pick(['WARN', 'BLOCK']),
          pick([0, 2, 50]),
        ]);

        // Things happen one after another. Online phones report at once, offline ones any number of steps later, so
        // every real moment lies between the events around it.
        type Event = Movement & { id: string; time: string };
        const recorded: Event[] = [];
        const waiting: (Event & { arrives: number })[] = [];
        const timeOf = async (id: string) =>
          (
            await c.query(
              `SELECT occurred_at::text AS t FROM gate_event WHERE client_event_id=$1`,
              [id],
            )
          ).rows[0].t as string;
        const send = async (e: Event) => {
          const r = await commit(c, e);
          if (r.out_status.startsWith('accepted'))
            recorded.push({ ...e, time: await timeOf(e.id) });
          else expect(e.offline, `run ${run}: ${r.out_status}`).toBe(false); // only an online guard is told no
          if (rnd() < 0.2) {
            const before = await state(c);
            const again = await commit(c, e);
            if (r.out_status.startsWith('accepted')) expect(again.out_status).toBe('duplicate');
            expect(await state(c)).toEqual(before);
          }
        };
        await c.query('SAVEPOINT arrival');
        const STEPS = 30;
        for (let i = 0; i < STEPS + 40; i++) {
          if (i < STEPS) {
            const car = pick(cars);
            const offline = rnd() < 0.7;
            const now = (await c.query(`SELECT clock_timestamp()::text AS t`)).rows[0].t as string;
            // Now and then two offline phones record the same car at the same moment.
            const twin = waiting.find((e) => e.plate === car.plate);
            const e: Event = {
              id: randomUUID(),
              plate: car.plate,
              dir: rnd() < 0.55 ? 'IN' : 'OUT',
              at: (offline && twin && rnd() < 0.15 ? twin.time : now) as unknown as Date,
              time: '',
              offline,
              uncertain: rnd() < 0.3,
              ...(car.v
                ? { kind: 'VEHICLE' as const, basis: car.v, reason: 'REG_ACTIVE_OK' }
                : car.pass
                  ? { kind: 'PASS' as const, basis: car.pass, reason: 'PASS_VALID' }
                  : {}),
            };
            e.time = e.at as unknown as string;
            if (offline) waiting.push({ ...e, arrives: i + Math.floor(rnd() * 35) });
            else await send(e);
          }
          for (const e of waiting.filter((x) => x.arrives === i).sort(() => rnd() - 0.5))
            await send(e);
        }
        const got = { ...(await state(c)), used: await used() };
        // An open "no partner" issue belongs to an event that has none, and every gap that is left has an open issue.
        const gaps = await c.query(
          `WITH m AS (
             SELECT client_event_id::text AS id, direction AS dir,
                    lag(direction) OVER w AS before, lead(direction) OVER w AS after, lag(client_event_id::text) OVER w AS before_id
               FROM gate_event WHERE plate_norm LIKE 'MH12RQ%'
             WINDOW w AS (PARTITION BY plate_norm ORDER BY occurred_at, direction, client_event_id)),
           open AS (SELECT detail->>'client_event_id' AS id FROM gate_sync_issue
                     WHERE resolved_at IS NULL AND kind IN ('OUT_WITHOUT_IN', 'DUPLICATE_IN'))
           SELECT (SELECT count(*)::int FROM open JOIN m USING (id)
                    WHERE NOT (coalesce(before = dir, dir = 'OUT') OR coalesce(after = dir, false))) AS wrongly_open,
                  (SELECT count(*)::int FROM m WHERE coalesce(before = dir, dir = 'OUT')
                      AND NOT EXISTS (SELECT 1 FROM open o WHERE o.id IN (m.id, m.before_id))) AS missing`,
        );
        expect(gaps.rows[0], `run ${run}`).toEqual({ wrongly_open: 0, missing: 0 });
        await c.query('ROLLBACK TO SAVEPOINT arrival');

        // The same recorded events in time order. An entry an online guard was refused is not an event.
        const ordered = (
          await c.query(
            `SELECT id FROM jsonb_to_recordset($1::jsonb) AS e(id uuid, dir gate_direction, time timestamptz)
              ORDER BY time, dir, id`,
            [JSON.stringify(recorded.map(({ id, dir, time }) => ({ id, dir, time })))],
          )
        ).rows.map((r) => recorded.find((e) => e.id === r.id)!);
        for (const e of ordered)
          await commit(c, { ...e, at: e.time as unknown as Date, offline: true });
        const want = { ...(await state(c)), used: await used() };
        expect(got, `run ${run}`).toEqual(want);

        // And, without asking the database: a car is inside when its last movement is an entry.
        const last = new Map(ordered.map((e) => [e.plate, e]));
        const inside = [...last.values()].filter((e) => e.dir === 'IN');
        expect(got.inside.map((x) => x.plate)).toEqual(inside.map((e) => e.plate).sort());
        expect(got.building).toBe(inside.length);
        for (const id of [ID.companyA1, ID.companyA2])
          expect(got.companies[id]).toBe(
            got.inside.filter((x) => x.company_counted && x.company_id === id).length,
          );
        await c.query('ROLLBACK TO SAVEPOINT day');
      }
    });
  }, 120_000);
});
