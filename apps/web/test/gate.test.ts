import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { BATCH_MAX, GateService, clockShift } from '../src/server/gate';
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

describe('a phone whose clock is wrong', () => {
  const HOUR = 3600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const logged = async (p: string) =>
    (
      await f.admin.query(
        `SELECT direction, occurred_at, flagged FROM gate_event WHERE plate_norm = $1 ORDER BY occurred_at`,
        [p],
      )
    ).rows as { direction: string; occurred_at: Date; flagged: boolean }[];
  const kinds = async (p: string) =>
    (await f.admin.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = $1`, [p])).rows.map(
      (r) => r.kind as string,
    );

  it.each([
    ['three hours fast', 3 * HOUR],
    ['a day and a half slow', -36 * HOUR],
  ])('%s: the times are corrected from its clock at sending', async (_, wrong) => {
    const p = plate();
    await register(p);
    const phone = Date.now() + wrong; // what the phone believes it is now
    const res = await gate.batch(
      guard,
      [
        ev(p, 'IN', { occurredAt: iso(phone - 2 * HOUR) }),
        ev(p, 'OUT', { occurredAt: iso(phone - HOUR) }),
      ],
      iso(phone),
    );
    expect(res.map((r) => r.status)).toEqual(['accepted', 'accepted']);
    const [vin, out] = await logged(p);
    expect(Math.abs(vin!.occurred_at.getTime() - (Date.now() - 2 * HOUR))).toBeLessThan(30_000);
    expect(Math.abs(out!.occurred_at.getTime() - (Date.now() - HOUR))).toBeLessThan(30_000);
    expect(await kinds(p)).toEqual([]);
  });

  it('an event that says how far its own clock was off is moved by that, not by the clock at sending', async () => {
    // The phone was three hours fast while it was offline and was put right before it sent.
    const p = plate();
    await register(p);
    const res = await gate.batch(
      guard,
      [
        ev(p, 'IN', { occurredAt: iso(Date.now() + HOUR), clockShiftMs: -3 * HOUR }),
        ev(p, 'OUT', { occurredAt: iso(Date.now() - HOUR) }), // after the clock was put right
      ],
      iso(Date.now()),
    );
    expect(res.map((r) => r.status)).toEqual(['accepted', 'accepted']);
    const [vin, out] = await logged(p);
    expect(Math.abs(vin!.occurred_at.getTime() - (Date.now() - 2 * HOUR))).toBeLessThan(30_000);
    expect(Math.abs(out!.occurred_at.getTime() - (Date.now() - HOUR))).toBeLessThan(30_000);
    expect(await kinds(p)).toEqual([]);
    // It takes the place of sentAt: the two are never added up.
    const q = plate();
    await register(q);
    const phone = Date.now() + 2 * HOUR;
    await gate.batch(guard, [ev(q, 'IN', { occurredAt: iso(phone - HOUR), clockShiftMs: -2 * HOUR })], iso(phone)); // prettier-ignore
    const [only] = await logged(q);
    await gate.record(guard, ev(q, 'OUT'));
    expect(Math.abs(only!.occurred_at.getTime() - (Date.now() - HOUR))).toBeLessThan(30_000);
  });

  it('a correction out of bounds is ignored, and nonsense in it never costs the entry', async () => {
    for (const clockShiftMs of [100 * HOUR, -100 * HOUR, 30_000, null, 'soon', Number.NaN]) {
      const p = plate();
      await register(p);
      const at = Date.now() - HOUR;
      const r = await gate.batch(guard, [
        ev(p, 'IN', { occurredAt: iso(at), clockShiftMs, clockUncertain: 'maybe' }),
      ] as never);
      expect(r[0]!.status).toBe('accepted');
      expect((await logged(p))[0]!.occurred_at.getTime()).toBe(at);
      await gate.record(guard, ev(p, 'OUT')); // leave the bay free for the next tests
    }
  });

  it('an event with an uncertain time is flagged and listed only while it decides who is inside', async () => {
    const [stays, left] = [plate(), plate()];
    await register(stays);
    await register(left);
    const at = (h: number) => ({ occurredAt: iso(Date.now() - h * HOUR), clockUncertain: true });
    const res = await gate.batch(guard, [
      ev(left, 'IN', at(5)),
      ev(stays, 'IN', at(4)),
      ev(left, 'OUT', at(3)),
    ]);
    expect(res.map((r) => r.status)).toEqual(['accepted_flagged', 'accepted_flagged', 'accepted']);
    const open = async (p: string) =>
      (
        await f.admin.query(
          `SELECT kind FROM gate_sync_issue WHERE plate_norm = $1 AND resolved_at IS NULL`,
          [p],
        )
      ).rows.map((r) => r.kind as string);
    expect(await open(stays)).toEqual(['CLOCK_WRONG']);
    expect(await open(left)).toEqual([]);
    // Its exit, seen online, settles the other one as well.
    await gate.record(guard, ev(stays, 'OUT'));
    expect(await open(stays)).toEqual([]);
  });

  it('a refusal is corrected the same way', async () => {
    const at = async (extra: object, sentAt?: unknown) => {
      const p = plate();
      const e = { clientEventId: randomUUID(), gateId: ID.gateA, plate: p, ...extra };
      expect((await gate.turnAway(guard, e, true, sentAt)).status).toBe('accepted');
      return Date.now() - (await logged(p))[0]!.occurred_at.getTime();
    };
    const fast = Date.now() + 3 * HOUR;
    const near = (ms: number, hours: number) => expect(Math.abs(ms - hours * HOUR)).toBeLessThan(30_000); // prettier-ignore
    near(await at({ occurredAt: iso(fast - 2 * HOUR) }, iso(fast)), 2);
    near(await at({ occurredAt: iso(fast - 2 * HOUR), clockShiftMs: -3 * HOUR }, iso(Date.now())), 2); // prettier-ignore
    near(await at({ occurredAt: iso(Date.now() - HOUR), clockUncertain: true }), 1);
    near(await at({ occurredAt: new Date(8.64e15), clockShiftMs: HOUR }), 0);
  });

  it('without the phone time an entry from the future is kept, flagged and listed, not dropped', async () => {
    const p = plate();
    await register(p);
    const res = await gate.batch(guard, [ev(p, 'IN', { occurredAt: iso(Date.now() + HOUR) })]);
    expect(res[0]).toMatchObject({ status: 'accepted_flagged', flagged: true });
    expect((await gate.inside(guard)).map((x) => x.plate)).toContain(p);
    expect((await logged(p))[0]!.occurred_at.getTime()).toBeLessThan(Date.now() + 1000);
    expect(await kinds(p)).toEqual(['CLOCK_WRONG']);
  });

  it('the correction is bounded, ignores travel time and ignores nonsense', () => {
    const now = new Date('2030-01-01T12:00:00Z');
    const at = (ms: number) => iso(now.getTime() + ms);
    expect(clockShift(at(HOUR), now)).toBe(-HOUR);
    expect(clockShift(at(-HOUR), now)).toBe(HOUR);
    expect(clockShift(at(-40_000), now)).toBe(0);
    expect(clockShift(at(73 * HOUR), now)).toBe(0);
    for (const x of [undefined, null, 5, {}, '', 'yesterday']) expect(clockShift(x, now)).toBe(0);
  });

  it('a time that cannot be moved is refused without holding up the rest', async () => {
    const p = plate();
    await register(p);
    const last = new Date(8.64e15);
    const res = await gate.batch(
      guard,
      [ev(plate(), 'OUT', { occurredAt: last }), ev(p)],
      iso(Date.now() - 2 * HOUR),
    );
    expect(res.map((r) => r.status)).toEqual(['invalid', 'accepted']);
  });
});

describe('offline entries and exits, as the log keeps them', () => {
  it('a registered car over its limit in "stop it" mode stays a registered car', async () => {
    const p = plate();
    await register(p);
    await f.admin.query(`UPDATE company SET bay_limit = 0 WHERE id = $1`, [ID.companyA1]);
    await f.admin.query(`UPDATE building SET quota_mode = 'BLOCK' WHERE id = $1`, [ID.buildingA]);
    try {
      const r = (await gate.batch(guard, [ev(p)]))[0]!;
      expect(r).toMatchObject({ status: 'accepted_flagged', reason: 'REG_OVER_LIMIT_ASK' });
      const { rows } = await f.admin.query(
        `SELECT company_id, reason_code, vehicle_id IS NOT NULL AS known FROM gate_event WHERE plate_norm = $1`,
        [p],
      );
      expect(rows).toEqual([
        { company_id: ID.companyA1, reason_code: 'REG_OVER_LIMIT_ASK', known: true },
      ]);
    } finally {
      await f.admin.query(`UPDATE company SET bay_limit = 10 WHERE id = $1`, [ID.companyA1]);
      await f.admin.query(`UPDATE building SET quota_mode = 'WARN' WHERE id = $1`, [ID.buildingA]);
    }
  });

  it('the same queue sent by two syncs at once is recorded once', async () => {
    const p = plate();
    await register(p);
    const queue = [ev(p), ev(p, 'OUT')];
    const both = await Promise.all([gate.batch(guard, queue), gate.batch(guard, queue)]);
    for (const i of [0, 1])
      expect(both.map((r) => r[i]!.status).sort()).toEqual(['accepted', 'duplicate']);
  });
});

describe('an offline entry is judged at the time it happened', () => {
  const HOUR = 3600_000;
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
  const kinds = async (p: string) =>
    (await f.admin.query(`SELECT kind FROM gate_sync_issue WHERE plate_norm = $1`, [p])).rows.map(
      (r) => r.kind as string,
    );
  /** Approved `decided` hours ago, good until `until` hours ago. */
  const approval = async (p: string, decided: number, until: number, status = 'APPROVED') =>
    (
      await f.admin.query(
        `INSERT INTO access_request (building_id, company_id, plate_norm, status, created_at, deadline_at, hard_deadline_at, admit_until, decided_at)
         VALUES ($1,$2,$3,$6, now() - make_interval(hours => $4), now(), now() + interval '1 hour', now() - make_interval(hours => $5), now() - make_interval(hours => $4))
         RETURNING id`,
        [ID.buildingA, ID.companyA1, p, decided, until, status],
      )
    ).rows[0].id as string;
  const pass = async (from: number, to: number, status = 'EXPIRED') =>
    (
      await f.admin.query(
        `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, created_at, valid_from, valid_to, status)
         VALUES ($1,$2,'Asha',$3,$3, now() - make_interval(hours => $4), now() - make_interval(hours => $4), now() - make_interval(hours => $5), $6)
         RETURNING id`,
        [ID.buildingA, ID.companyA1, randomUUID(), from, to, status],
      )
    ).rows[0].id as string;
  const enter = async (p: string, hoursAgo: number, extra = {}) =>
    (await gate.batch(guard, [ev(p, 'IN', { occurredAt: at(hoursAgo), ...extra })]))[0]!;

  it('an approval that has run out since: named or found by the plate', async () => {
    for (const named of [true, false]) {
      const p = plate();
      const requestId = await approval(p, 6, 2);
      const r = await enter(p, 4, named ? { requestId } : {});
      expect(r).toMatchObject({ status: 'accepted', flagged: false, reason: 'APPROVED_REQUEST' });
      expect(await kinds(p)).toEqual([]);
      const used = await f.admin.query(
        `SELECT consumed_at IS NOT NULL AS used FROM access_request WHERE id = $1`,
        [requestId],
      );
      expect(used.rows).toEqual([{ used: true }]);
    }
  });

  it('a pass that has ended since', async () => {
    const p = plate();
    const passId = await pass(6, 2);
    const r = await enter(p, 4, { passId });
    expect(r).toMatchObject({ status: 'accepted', flagged: false, reason: 'PASS_VALID' });
    expect(await kinds(p)).toEqual([]);
  });

  it('a registration that ended since', async () => {
    const p = plate();
    await register(p);
    await f.admin.query(
      `UPDATE vehicle SET valid_until = (now() AT TIME ZONE 'Asia/Kolkata')::date - 1 WHERE plate_norm = $1`,
      [p],
    );
    expect(await enter(p, 30)).toMatchObject({ status: 'accepted', reason: 'REG_ACTIVE_OK' });
    expect(await kinds(p)).toEqual([]);
  });

  it.each([
    ['after the approval ran out', () => ({ decided: 6, until: 4, entered: 2 })],
    ['before anybody approved it', () => ({ decided: 2, until: -2, entered: 4 })],
  ])('%s it is still listed', async (_, make) => {
    const { decided, until, entered } = make();
    const p = plate();
    const requestId = await approval(p, decided, until);
    expect((await enter(p, entered, { requestId })).status).toBe('accepted_flagged');
    expect(await kinds(p)).toEqual(['OFFLINE_OVERRIDE']);
  });

  it('a revoked approval or pass is listed, whatever time the phone gives', async () => {
    const [a, b] = [plate(), plate()];
    const requestId = await approval(a, 6, 2, 'REVOKED');
    expect((await enter(a, 4, { requestId })).status).toBe('accepted_flagged');
    const passId = await pass(6, 2, 'REVOKED');
    expect((await enter(b, 4, { passId })).status).toBe('accepted_flagged');
    expect([await kinds(a), await kinds(b)]).toEqual([['OFFLINE_OVERRIDE'], ['OFFLINE_OVERRIDE']]);
  });

  it('a pass from before it existed is listed, and a time in the future counts as now', async () => {
    const [a, b] = [plate(), plate()];
    // The window starts in the past, but the pass was only made an hour ago.
    const passId = await pass(6, -2, 'ACTIVE');
    await f.admin.query(
      `UPDATE visitor_pass SET created_at = now() - interval '1 hour' WHERE id = $1`,
      [passId],
    );
    expect((await enter(a, 4, { passId })).status).toBe('accepted_flagged');
    expect(await kinds(a)).toEqual(['OFFLINE_OVERRIDE']);
    const later = await pass(-1, -5, 'ACTIVE'); // starts in an hour
    expect((await enter(b, -2, { passId: later })).status).toBe('accepted_flagged');
    expect((await kinds(b)).sort()).toEqual(['CLOCK_WRONG', 'OFFLINE_OVERRIDE']);
  });

  it('online, the same expired approval still admits nobody', async () => {
    const p = plate();
    const requestId = await approval(p, 6, 2);
    expect((await gate.record(guard, ev(p, 'IN', { requestId, occurredAt: at(4) }))).status).toBe(
      'ask',
    );
  });
});

describe('two companies approve the same plate', () => {
  it('using the newer approval leaves the older one usable', async () => {
    const p = plate();
    for (const [company, minutes] of [
      [ID.companyA1, 20],
      [ID.companyA2, 10],
    ])
      await f.admin.query(
        `INSERT INTO access_request (building_id, company_id, plate_norm, status, deadline_at, hard_deadline_at, admit_until, decided_at)
         VALUES ($1,$2,$3,'APPROVED', now() + interval '1 hour', now() + interval '2 hours', now() + interval '3 hours',
                 now() - make_interval(mins => $4))`,
        [ID.buildingA, company, p, minutes],
      );
    for (let i = 0; i < 2; i++) {
      expect(await gate.record(guard, ev(p))).toMatchObject({ reason: 'APPROVED_REQUEST' });
      expect((await gate.record(guard, ev(p, 'OUT'))).status).toBe('accepted');
    }
    expect((await gate.record(guard, ev(p))).status).toBe('ask'); // both are used now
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
    const fresh = new GateService(f.freshDb());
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
