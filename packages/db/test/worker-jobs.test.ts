import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoCloseStale, createDb, recomputeOccupancy } from '../src/index';
import { env } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/** The worker jobs run as the cross-tenant worker role against the fixture world. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 3 });
const db = createDb(env('DATABASE_URL_WORKER'), { poolMax: 3 });
const HOUR = 3600_000;

async function enterAt(plate: string, hoursAgo: number, counted: boolean) {
  const at = new Date(Date.now() - hoursAgo * HOUR);
  const { rows } = await admin.query(
    `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code,
                             occurred_at, company_id, company_counted)
     VALUES ($1,$2,$3,$4,'IN','ALLOWED','REG_ACTIVE_OK',$5,$6,$7) RETURNING id`,
    [randomUUID(), ID.buildingA, ID.gateA, plate, at, counted ? ID.companyA1 : null, counted],
  );
  await admin.query(
    `INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, company_id, company_counted, since)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [ID.buildingA, plate, rows[0].id, counted ? ID.companyA1 : null, counted, at],
  );
  await admin.query(
    'UPDATE building_occupancy SET inside_total = inside_total + 1 WHERE building_id=$1',
    [ID.buildingA],
  );
  if (counted)
    await admin.query(
      'UPDATE company_occupancy SET inside_count = inside_count + 1 WHERE company_id=$1',
      [ID.companyA1],
    );
}

const counters = async () => {
  const b = await admin.query('SELECT inside_total FROM building_occupancy WHERE building_id=$1', [
    ID.buildingA,
  ]);
  const c = await admin.query('SELECT inside_count FROM company_occupancy WHERE company_id=$1', [
    ID.companyA1,
  ]);
  return { building: b.rows[0].inside_total as number, company: c.rows[0].inside_count as number };
};

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await db.disconnect();
});

let base = { building: 0, company: 0 };

describe('auto-close', () => {
  it('closes only vehicles inside longer than the building allows, and corrects the counters', async () => {
    base = await counters();
    await enterAt('MH12OLD0001', 30, true);
    await enterAt('MH12OLD0002', 30, false);
    await enterAt('MH12NEW0001', 1, true);
    expect(await counters()).toEqual({ building: base.building + 3, company: base.company + 2 });

    const r = await autoCloseStale(db);
    expect(r.closed).toBe(2);

    const left = await admin.query(
      'SELECT plate_norm FROM vehicle_inside WHERE building_id=$1 ORDER BY 1',
      [ID.buildingA],
    );
    expect(left.rows.map((x) => x.plate_norm)).toContain('MH12NEW0001');
    expect(left.rows.map((x) => x.plate_norm)).not.toContain('MH12OLD0001');
    expect(await counters()).toEqual({ building: base.building + 1, company: base.company + 1 });

    const ev = await admin.query(
      `SELECT plate_norm, direction, result, reason_code, company_counted FROM gate_event
        WHERE building_id=$1 AND result='AUTO_CLOSED' ORDER BY plate_norm`,
      [ID.buildingA],
    );
    expect(ev.rows).toEqual([
      {
        plate_norm: 'MH12OLD0001',
        direction: 'OUT',
        result: 'AUTO_CLOSED',
        reason_code: 'AUTO_CLOSE',
        company_counted: true,
      },
      {
        plate_norm: 'MH12OLD0002',
        direction: 'OUT',
        result: 'AUTO_CLOSED',
        reason_code: 'AUTO_CLOSE',
        company_counted: false,
      },
    ]);
    const audit = await admin.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE building_id=$1 AND action='gate.auto_close' AND actor_kind='SYSTEM'`,
      [ID.buildingA],
    );
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(2);
  });

  it('a company admin sees only their own company auto-closed exits', async () => {
    const see = async (adminId: string, companyId: string) => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE app_rw');
        await c.query(
          `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
                  set_config('app.company_id',$3,true), set_config('app.role','company_admin',true)`,
          [adminId, ID.buildingA, companyId],
        );
        const r = await c.query(
          `SELECT plate_norm FROM gate_event WHERE result='AUTO_CLOSED' ORDER BY plate_norm`,
        );
        return r.rows.map((x) => x.plate_norm as string);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    expect(await see(ID.adminA1, ID.companyA1)).toEqual(['MH12OLD0001']);
    expect(await see(ID.adminA2, ID.companyA2)).toEqual([]);
  });

  it('a second run changes nothing', async () => {
    expect((await autoCloseStale(db)).closed).toBe(0);
  });
});

describe('nightly recompute', () => {
  it('corrects drifted counters, stamps the time and audits the correction', async () => {
    await admin.query('UPDATE building_occupancy SET inside_total = 9 WHERE building_id=$1', [
      ID.buildingA,
    ]);
    await admin.query('UPDATE company_occupancy SET inside_count = 4 WHERE company_id=$1', [
      ID.companyA1,
    ]);
    const r = await recomputeOccupancy(db);
    expect(r.corrected).toBeGreaterThanOrEqual(2);
    // The fixture's counters were never in step with its vehicle_inside rows; the job makes them agree.
    const truth = await admin.query(
      `SELECT count(*)::int AS b, count(*) FILTER (WHERE company_counted AND company_id=$2)::int AS c
         FROM vehicle_inside WHERE building_id=$1`,
      [ID.buildingA, ID.companyA1],
    );
    const want = { building: truth.rows[0].b as number, company: truth.rows[0].c as number };
    expect(await counters()).toEqual(want);
    const stamp = await admin.query(
      'SELECT recomputed_at FROM building_occupancy WHERE building_id=$1',
      [ID.buildingA],
    );
    expect(stamp.rows[0].recomputed_at).toBeInstanceOf(Date);
    const audit = await admin.query(
      `SELECT detail FROM audit_log WHERE building_id=$1 AND action='occupancy.drift_corrected' ORDER BY at DESC LIMIT 1`,
      [ID.buildingA],
    );
    expect(audit.rows[0].detail.drift).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'building', was: 9, now: want.building }),
        expect.objectContaining({ scope: 'company', was: 4, now: want.company }),
      ]),
    );
  });

  it('creates a missing building counter', async () => {
    await admin.query('DELETE FROM building_occupancy WHERE building_id=$1', [ID.buildingB]);
    await recomputeOccupancy(db);
    const r = await admin.query('SELECT 1 FROM building_occupancy WHERE building_id=$1', [
      ID.buildingB,
    ]);
    expect(r.rowCount).toBe(1);
  });

  it('a clean run corrects nothing', async () => {
    expect((await recomputeOccupancy(db)).corrected).toBe(0);
  });
});
