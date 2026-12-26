import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { BATCH_MAX, GateService } from '../src/server/gate';
import { ID, setup, signIn, type Fixture } from './helpers';
import type { AuthContext } from '../src/server/auth/types';

let f: Fixture;
let gate: GateService;
let guard: AuthContext;
let mgr: AuthContext;
let n = 0;

/** A fresh registered plate for company A1 each time, so tests do not depend on each other. */
const plate = () => `MH12GS${String(1000 + n++)}`;
async function register(p: string, company = ID.companyA1) {
  await f.admin.query(
    `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,$3)`,
    [ID.buildingA, company, p],
  );
}
const ev = (p: string, direction: 'IN' | 'OUT' = 'IN', extra = {}) => ({
  clientEventId: randomUUID(),
  gateId: ID.gateA,
  direction,
  plate: p,
  ...extra,
});
const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};

beforeAll(async () => {
  f = await setup();
  gate = new GateService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  const dev = await f.auth.registerDevice(mgr, 'Test gate phone');
  guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  // A clean slate for the counters this file reasons about.
  await f.admin.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
  await f.admin.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
    ID.buildingA,
  ]);
  await f.admin.query(`UPDATE building SET total_bays = 100 WHERE id = $1`, [ID.buildingA]);
});
afterAll(async () => {
  await f.close();
});

describe('lookup', () => {
  it('answers ALLOW for a registered vehicle with its company and usage', async () => {
    const p = plate();
    await register(p);
    const r = await gate.lookup(guard, { plate: p.toLowerCase(), gateId: ID.gateA });
    expect(r).toMatchObject({
      plate: p,
      outcome: 'ALLOW',
      reason: 'REG_ACTIVE_OK',
      flagged: false,
      alreadyInside: false,
      company: { id: ID.companyA1 },
      basis: { kind: 'VEHICLE' },
    });
    expect(r.usage.companyLimit).toBe(10);
  });

  it('answers ASK for an unknown plate and writes no gate event', async () => {
    const p = plate();
    const r = await gate.lookup(guard, { plate: p, gateId: ID.gateA });
    expect(r).toMatchObject({ outcome: 'ASK', reason: 'UNKNOWN_ASK', company: null });
    const rows = await f.admin.query(`SELECT 1 FROM gate_event WHERE plate_norm = $1`, [p]);
    expect(rows.rowCount).toBe(0);
  });

  it('answers DENY for a blocklisted plate and records a DENIED event', async () => {
    const p = plate();
    await register(p);
    await f.admin.query(`INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,$2)`, [
      ID.buildingA,
      p,
    ]);
    const r = await gate.lookup(guard, { plate: p, gateId: ID.gateA });
    expect(r).toMatchObject({ outcome: 'DENY', reason: 'BLOCKLISTED' });
    const rows = await f.admin.query(`SELECT result FROM gate_event WHERE plate_norm = $1`, [p]);
    expect(rows.rows).toEqual([{ result: 'DENIED' }]);
    // checking the same blocked plate again straight away records nothing new
    await gate.lookup(guard, { plate: p, gateId: ID.gateA });
    await gate.lookup(guard, { plate: p, gateId: ID.gateA });
    const again = await f.admin.query(`SELECT result FROM gate_event WHERE plate_norm = $1`, [p]);
    expect(again.rowCount).toBe(1);
  });

  it('refuses a malformed plate and a malformed gate id', async () => {
    await rejects(gate.lookup(guard, { plate: 'ab', gateId: ID.gateA }), 'plate_too_short');
    await rejects(gate.lookup(guard, { plate: plate(), gateId: 'nope' }), 'invalid_gate');
  });

  it('is for guards and managers only', async () => {
    const admin = (await signIn(f, 'admin.a1@example.com')).ctx;
    await rejects(gate.lookup(admin, { plate: plate(), gateId: ID.gateA }), 'forbidden');
    await rejects(gate.inside(admin), 'forbidden');
    await rejects(gate.record(admin, ev(plate())), 'forbidden');
  });
});

describe('recording entries and exits', () => {
  it('admits a registered vehicle, shows it inside, and lets it leave', async () => {
    const p = plate();
    await register(p);
    const r = await gate.record(guard, ev(p));
    expect(r).toMatchObject({ status: 'accepted', flagged: false, reason: 'REG_ACTIVE_OK' });
    expect((await gate.inside(guard)).map((x) => x.plate)).toContain(p);
    expect((await gate.lookup(guard, { plate: p, gateId: ID.gateA })).alreadyInside).toBe(true);
    const out = await gate.record(guard, ev(p, 'OUT'));
    expect(out.status).toBe('accepted');
    expect((await gate.inside(guard)).map((x) => x.plate)).not.toContain(p);
  });

  it('reports an ASK and a DENY instead of admitting, whatever the client claims', async () => {
    const unknown = plate();
    expect((await gate.record(guard, ev(unknown))).status).toBe('ask');
    const blocked = plate();
    await register(blocked);
    await f.admin.query(`INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,$2)`, [
      ID.buildingA,
      blocked,
    ]);
    expect((await gate.record(guard, ev(blocked))).status).toBe('denied');
    const inside = (await gate.inside(guard)).map((x) => x.plate);
    expect(inside).not.toContain(unknown);
    expect(inside).not.toContain(blocked);
  });

  it('is idempotent on the client event id and refuses a second entry', async () => {
    const p = plate();
    await register(p);
    const e = ev(p);
    const first = await gate.record(guard, e);
    expect((await gate.record(guard, e)).status).toBe('duplicate');
    expect(first.status).toBe('accepted');
    expect((await gate.record(guard, ev(p))).status).toBe('rejected_already_inside');
  });

  it('records a turn-away and counts nothing', async () => {
    const p = plate();
    const before = (await gate.board(guard)).inside;
    const r = await gate.turnAway(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      plate: p,
    });
    expect(r.status).toBe('accepted');
    expect((await gate.board(guard)).inside).toBe(before);
    const rows = await f.admin.query(
      `SELECT result, reason_code FROM gate_event WHERE plate_norm = $1`,
      [p],
    );
    expect(rows.rows).toEqual([{ result: 'TURNED_AWAY', reason_code: 'MANUAL_REFUSAL' }]);
  });

  it('a gate from another building is refused', async () => {
    const p = plate();
    await register(p);
    const r = await gate.record(guard, ev(p, 'IN', { gateId: ID.gateB }));
    expect(r.status).toBe('rejected_gate');
  });

  it('a malformed event is reported, not thrown', async () => {
    const r = await gate.record(guard, { ...ev(plate()), clientEventId: 'nope' });
    expect(r.status).toBe('invalid');
  });

  it('a manager can use the gate too', async () => {
    const p = plate();
    await register(p);
    expect((await gate.record(mgr, ev(p))).status).toBe('accepted');
  });
});

describe('quota modes', () => {
  it('WARN admits over the limit flagged; BLOCK asks', async () => {
    const p1 = plate();
    const p2 = plate();
    await register(p1);
    await register(p2);
    await f.admin.query(`UPDATE company SET bay_limit = 0 WHERE id = $1`, [ID.companyA1]);
    try {
      const warn = await gate.record(guard, ev(p1));
      expect(warn).toMatchObject({
        status: 'accepted_flagged',
        flagged: true,
        reason: 'REG_OVER_LIMIT_WARN',
      });
      await f.admin.query(`UPDATE building SET quota_mode = 'BLOCK' WHERE id = $1`, [ID.buildingA]);
      expect((await gate.record(guard, ev(p2))).status).toBe('ask');
    } finally {
      await f.admin.query(`UPDATE company SET bay_limit = 10 WHERE id = $1`, [ID.companyA1]);
      await f.admin.query(`UPDATE building SET quota_mode = 'WARN' WHERE id = $1`, [ID.buildingA]);
    }
  });
});

describe('offline batch', () => {
  it('replays events in order, once, and reports each', async () => {
    const [a, b] = [plate(), plate()];
    await register(a);
    await register(b);
    const events = [ev(a), ev(b), ev(a, 'OUT')];
    const first = await gate.batch(guard, events);
    expect(first.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
    const again = await gate.batch(guard, events);
    expect(again.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    const inside = (await gate.inside(guard)).map((x) => x.plate);
    expect(inside).toContain(b);
    expect(inside).not.toContain(a);
  });

  it('records an entry whose rules changed while offline as flagged, and lists it for the manager', async () => {
    const p = plate();
    // The guard saw an unknown plate offline and let it in; the policy is "require approval".
    const r = (await gate.batch(guard, [ev(p)]))[0]!;
    expect(r).toMatchObject({ status: 'accepted_flagged', flagged: true });
    const issues = await f.admin.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = $1`, [
      p,
    ]);
    expect(issues.rows).toEqual([{ kind: 'OFFLINE_OVERRIDE' }]);
  });

  it('rejects events older than 72 hours and keeps going with the rest', async () => {
    const p = plate();
    await register(p);
    const old = ev(plate(), 'IN', { occurredAt: new Date(Date.now() - 80 * 3600_000) });
    const res = await gate.batch(guard, [old, ev(p)]);
    expect(res.map((r) => r.status)).toEqual(['rejected_old', 'accepted']);
  });

  it('refuses only the event the database cannot store, not the entries behind it', async () => {
    const p = plate();
    await register(p);
    const bad = ev(plate(), 'IN', { occurredAt: new Date('-000500-01-01T00:00:00Z') });
    const res = await gate.batch(guard, [bad, ev(p)]);
    expect(res.map((r) => r.status)).toEqual(['invalid', 'accepted']);
  });

  it('refuses a batch that is too large or not a list', async () => {
    await rejects(
      gate.batch(
        guard,
        Array.from({ length: BATCH_MAX + 1 }, () => ev(plate())),
      ),
      'batch_too_large',
    );
    await rejects(gate.batch(guard, 'nope' as never), 'batch_too_large');
  });

  it('a manager session has no device, so it cannot replay offline events', async () => {
    const p = plate();
    await register(p);
    expect((await gate.batch(mgr, [ev(p)]))[0]!.status).toBe('rejected_device');
  });
});

describe('two entries racing for the last bay', () => {
  it('admit exactly one when the building is full in BLOCK mode', async () => {
    const [a, b] = [plate(), plate()];
    await register(a);
    await register(b, ID.companyA2);
    const { rows } = await f.admin.query(
      `SELECT inside_total FROM building_occupancy WHERE building_id = $1`,
      [ID.buildingA],
    );
    const now = rows[0].inside_total as number;
    await f.admin.query(`UPDATE building SET total_bays = $2, quota_mode = 'BLOCK' WHERE id = $1`, [
      ID.buildingA,
      now + 1,
    ]);
    try {
      const results = await Promise.all([gate.record(guard, ev(a)), gate.record(guard, ev(b))]);
      expect(results.map((r) => r.status).sort()).toEqual(['accepted', 'ask']);
    } finally {
      await f.admin.query(
        `UPDATE building SET total_bays = 100, quota_mode = 'WARN' WHERE id = $1`,
        [ID.buildingA],
      );
    }
  });
});

describe('lookup rate limit', () => {
  it('allows 120 checks a minute per tablet and then asks the guard to wait', async () => {
    const fresh = new GateService(f.db); // its own counter, so other tests are not counted
    for (let i = 0; i < 120; i++)
      await fresh.lookup(guard, { plate: 'MH12ZZ0001', gateId: ID.gateA });
    await rejects(
      fresh.lookup(guard, { plate: 'MH12ZZ0001', gateId: ID.gateA }),
      'too_many_checks',
    );
    // another tablet is not affected
    const other = { ...guard, deviceId: randomUUID() };
    await expect(
      fresh.lookup(other, { plate: 'MH12ZZ0001', gateId: ID.gateA }),
    ).resolves.toBeDefined();
  }, 60_000);
});

describe('building time zone', () => {
  const zone = (tz: string) =>
    f.admin.query(`UPDATE building SET timezone = $2 WHERE id = $1`, [ID.buildingA, tz]);

  it('tells the guard screen which zone to show times in', async () => {
    try {
      await zone('Asia/Dubai');
      expect((await gate.board(guard)).timeZone).toBe('Asia/Dubai');
    } finally {
      await zone('Asia/Kolkata');
    }
  });

  it('drops an expired registration from the saved list by the building day', async () => {
    const p = plate();
    await register(p);
    await f.admin.query(`UPDATE vehicle SET valid_until = '2030-01-01' WHERE plate_norm = $1`, [p]);
    // 11:00 UTC on 1 January is already 2 January at UTC+14, and still 1 January in India.
    const at = new GateService(f.db, () => new Date('2030-01-01T11:00:00Z'));
    const saved = async () => (await at.offlineCache(guard)).map((x) => x.plate);
    expect(await saved()).toContain(p);
    try {
      await zone('Pacific/Kiritimati');
      expect(await saved()).not.toContain(p);
    } finally {
      await zone('Asia/Kolkata');
    }
  });
});
