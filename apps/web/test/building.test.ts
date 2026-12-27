import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import {
  BuildingService,
  EXPORT_MAX,
  LOG_PAGE,
  parseLogFilter,
  zonedDayBound,
} from '../src/server/building';
import { GateService } from '../src/server/gate';
import type { AuthContext } from '../src/server/auth/types';
import { ID, setup, signIn, type Fixture } from './helpers';

let f: Fixture;
let building: BuildingService;
let gate: GateService;
let mgr: AuthContext;
let guard: AuthContext;
let admin1: AuthContext;
let admin2: AuthContext;

const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};
const valid = {
  totalBays: 40,
  quotaMode: 'BLOCK',
  unknownPolicy: 'ADMIT_AND_FLAG',
  escalationMinutes: 5,
  smsAfterMinutes: 2,
  hardTimeoutMinutes: 30,
  autoCloseHours: 18,
  approvalWindowMinutes: 120,
  passDefaultHours: 8,
  passDefaultEntries: 2,
  photoRetentionDays: 14,
  eventRetentionMonths: 6,
};

beforeAll(async () => {
  f = await setup();
  building = new BuildingService(f.db);
  gate = new GateService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  admin1 = (await signIn(f, 'admin.a1@example.com')).ctx;
  admin2 = (await signIn(f, 'admin.a2@example.com')).ctx;
  const dev = await f.auth.registerDevice(mgr, 'Building test phone');
  guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  await f.admin.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
  await f.admin.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
    ID.buildingA,
  ]);
});
afterAll(async () => {
  await f.close();
});

describe('settings', () => {
  it('a manager reads and updates them, and the change is audited', async () => {
    await building.updateSettings(mgr, valid);
    expect(await building.getSettings(mgr)).toEqual(valid);
    const a = await f.admin.query(
      `SELECT detail FROM audit_log WHERE action = 'settings.updated' AND actor_id = $1`,
      [ID.mgrA],
    );
    expect(a.rowCount).toBeGreaterThan(0);
    await building.updateSettings(mgr, {
      ...valid,
      totalBays: 0,
      quotaMode: 'WARN',
      unknownPolicy: 'REQUIRE_APPROVAL',
    });
  });

  it('refuses values the database would refuse, and a timeout that is not after the escalation', async () => {
    for (const bad of [
      { ...valid, totalBays: -1 },
      { ...valid, autoCloseHours: 5 },
      { ...valid, approvalWindowMinutes: 14 },
      { ...valid, approvalWindowMinutes: 1441 },
      { ...valid, escalationMinutes: 0 },
      { ...valid, passDefaultHours: 0 },
      { ...valid, passDefaultHours: 169 },
      { ...valid, passDefaultEntries: 51 },
      { ...valid, photoRetentionDays: 0 },
      { ...valid, photoRetentionDays: 91 },
      { ...valid, eventRetentionMonths: 0 },
      { ...valid, eventRetentionMonths: 37 },
      { ...valid, quotaMode: 'NEVER' },
      { ...valid, escalationMinutes: 10, hardTimeoutMinutes: 10 },
      { ...valid, totalBays: 1.5 },
      'nope',
    ])
      await rejects(building.updateSettings(mgr, bad), 'invalid_settings');
  });

  it('nobody else can read or change them', async () => {
    for (const who of [guard, admin1]) {
      await rejects(building.getSettings(who), 'forbidden');
      await rejects(building.updateSettings(who, valid), 'forbidden');
    }
  });
});

describe('gates', () => {
  it('adds, renames and lists; names are unique', async () => {
    await building.addGate(mgr, 'Side gate');
    await rejects(building.addGate(mgr, 'Side gate'), 'gate_name_in_use');
    await rejects(building.addGate(mgr, '  '), 'invalid_gate_name');
    const gates = await building.listGates(mgr);
    const side = gates.find((g) => g.name === 'Side gate')!;
    await building.renameGate(mgr, side.id, 'Service gate');
    expect((await building.listGates(mgr)).map((g) => g.name)).toContain('Service gate');
    await rejects(building.renameGate(mgr, side.id, 'Main gate A'), 'gate_name_in_use');
    await rejects(building.renameGate(mgr, randomUUID(), 'Anything'), 'not_found');
    await rejects(building.addGate(guard, 'Nope'), 'forbidden');
  });

  it('a manager of another building cannot rename this building gate', async () => {
    const mgrB = (await signIn(f, 'mgr.b@example.com')).ctx;
    await rejects(building.renameGate(mgrB, ID.gateA, 'Hijacked'), 'not_found');
  });
});

describe('blocklist', () => {
  it('adds with a normalised plate, refuses a duplicate, removes, and audits both', async () => {
    await building.addToBlocklist(mgr, { plate: 'mh 12 zz-9001', reason: 'Synthetic: tailgating' });
    await rejects(building.addToBlocklist(mgr, { plate: 'MH12ZZ9001' }), 'already_blocked');
    await rejects(building.addToBlocklist(mgr, { plate: 'x' }), 'plate_too_short');
    await rejects(
      building.addToBlocklist(mgr, { plate: 'MH12ZZ9002', reason: 'x'.repeat(201) }),
      'reason_too_long',
    );
    const list = await building.listBlocklist(mgr);
    const entry = list.find((e) => e.plate === 'MH12ZZ9001')!;
    expect(entry.reason).toBe('Synthetic: tailgating');
    await building.removeFromBlocklist(mgr, entry.id);
    await rejects(building.removeFromBlocklist(mgr, entry.id), 'not_found');
    await rejects(building.removeFromBlocklist(mgr, 'not-a-uuid'), 'not_found');
    const a = await f.admin.query(
      `SELECT action FROM audit_log WHERE subject_id = $1 ORDER BY id`,
      [entry.id],
    );
    expect(a.rows.map((r) => r.action)).toEqual(['blocklist.added', 'blocklist.removed']);
  });

  it('a blocklisted plate is then denied at the gate', async () => {
    await building.addToBlocklist(mgr, { plate: 'MH12ZZ9003' });
    const r = await gate.lookup(guard, { plate: 'MH12ZZ9003', gateId: ID.gateA });
    expect(r).toMatchObject({ outcome: 'DENY', reason: 'BLOCKLISTED' });
  });

  it('only a manager manages it; the list is not shown to guards or company admins', async () => {
    for (const who of [guard, admin1]) {
      await rejects(building.listBlocklist(who), 'forbidden');
      await rejects(building.addToBlocklist(who, { plate: 'MH12ZZ9004' }), 'forbidden');
    }
  });
});

describe('sync issues', () => {
  it('lists open issues and resolves them once, by the manager', async () => {
    await gate.batch(guard, [
      { clientEventId: randomUUID(), gateId: ID.gateA, direction: 'OUT', plate: 'MH12SY0001' },
    ]);
    const open = (await building.listSyncIssues(mgr)).filter((i) => i.plate === 'MH12SY0001');
    expect(open.map((i) => i.kind)).toEqual(['OUT_WITHOUT_IN']);
    await building.resolveSyncIssue(mgr, open[0]!.id);
    await rejects(building.resolveSyncIssue(mgr, open[0]!.id), 'not_found');
    expect((await building.listSyncIssues(mgr)).some((i) => i.plate === 'MH12SY0001')).toBe(false);
    await rejects(building.listSyncIssues(guard), 'forbidden');
    await rejects(building.resolveSyncIssue(guard, open[0]!.id), 'forbidden');
  });
});

describe('overview', () => {
  it('shows who is inside, usage per company, and what needs attention', async () => {
    await f.admin.query(
      `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,'MH12OV0001'),($1,$3,'MH12OV0002')`,
      [ID.buildingA, ID.companyA1, ID.companyA2],
    );
    for (const p of ['MH12OV0001', 'MH12OV0002'])
      expect(
        (
          await gate.record(guard, {
            clientEventId: randomUUID(),
            gateId: ID.gateA,
            direction: 'IN',
            plate: p,
          })
        ).status,
      ).toBe('accepted');
    // One has been inside for a long time.
    await f.admin.query(
      `UPDATE vehicle_inside SET since = now() - interval '14 hours' WHERE plate_norm = 'MH12OV0002'`,
    );

    const o = await building.overview(mgr);
    expect(o.building.inside).toBeGreaterThanOrEqual(2);
    expect(o.companies.find((c) => c.id === ID.companyA1)).toMatchObject({ bayLimit: 10 });
    expect(o.companies.find((c) => c.id === ID.companyA1)!.inside).toBeGreaterThanOrEqual(1);
    const inside = Object.fromEntries(o.inside.map((v) => [v.plate, v]));
    expect(inside.MH12OV0001).toMatchObject({ overstay: false, registered: true });
    expect(inside.MH12OV0002).toMatchObject({ overstay: true });
    expect(o.requestsWaiting).toBe(2); // the fixture world has two pending requests
    expect(o.recent.length).toBeGreaterThan(0);
    await rejects(building.overview(guard), 'forbidden');
    await rejects(building.overview(admin1), 'forbidden');
  });
});

describe('gate log', () => {
  it('filters by result, company and flag, and a company admin sees only their own company', async () => {
    await f.admin.query(
      `INSERT INTO vehicle (building_id, company_id, plate_norm) VALUES ($1,$2,'MH12LG0001'),($1,$3,'MH12LG0002')`,
      [ID.buildingA, ID.companyA1, ID.companyA2],
    );
    for (const p of ['MH12LG0001', 'MH12LG0002'])
      await gate.record(guard, {
        clientEventId: randomUUID(),
        gateId: ID.gateA,
        direction: 'IN',
        plate: p,
      });
    await gate.turnAway(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      plate: 'MH12LG0003',
    });

    const all = await building.log(mgr, {});
    const plates = all.rows.map((r) => r.plate);
    expect(plates).toEqual(expect.arrayContaining(['MH12LG0001', 'MH12LG0002', 'MH12LG0003']));
    expect(all.rows.find((r) => r.plate === 'MH12LG0001')).toMatchObject({
      company: 'Brightpath Labs',
      direction: 'IN',
      gate: 'Main gate A',
    });

    const turned = await building.log(mgr, { result: 'TURNED_AWAY' });
    expect(turned.rows.every((r) => r.result === 'TURNED_AWAY')).toBe(true);
    const a1 = await building.log(mgr, { companyId: ID.companyA1 });
    expect(a1.rows.every((r) => r.company === 'Brightpath Labs')).toBe(true);

    const mine = (await building.log(admin2, {})).rows.map((r) => r.plate);
    expect(mine).toContain('MH12LG0002');
    expect(mine).not.toContain('MH12LG0001');
    expect(mine).not.toContain('MH12LG0003');
    await rejects(building.log(guard, {}), 'forbidden');
  });

  it('is filtered by plate, as typed or in part, on screen and in the file', async () => {
    for (const plate of ['MH12PF7001', 'MH12PF7002'])
      await gate.turnAway(guard, { clientEventId: randomUUID(), gateId: ID.gateA, plate });
    const find = async (plate: string) =>
      (await building.log(mgr, parseLogFilter({ plate }))).rows.map((r) => r.plate);
    expect(await find('mh 12 pf-7001')).toEqual(['MH12PF7001']);
    expect((await find('PF700')).sort()).toEqual(['MH12PF7001', 'MH12PF7002']);
    expect(await find('MH12PF7003')).toEqual([]);
    const { csv } = await building.exportLog(mgr, parseLogFilter({ plate: 'MH12PF7002' }));
    expect(csv).toContain('MH12PF7002');
    expect(csv).not.toContain('MH12PF7001');
    // another company's plate stays out of reach
    expect((await building.log(admin2, { plate: 'PF700' })).rows).toEqual([]);
  });

  it('pages newest first without repeats or gaps', async () => {
    for (let i = 0; i < LOG_PAGE + 5; i++)
      await gate.turnAway(guard, {
        clientEventId: randomUUID(),
        gateId: ID.gateA,
        plate: `MH12PG${String(1000 + i)}`,
      });
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await building.log(mgr, {
        result: 'TURNED_AWAY',
        ...(cursor ? { cursor } : {}),
      });
      for (const r of page.rows) {
        expect(seen.has(r.id)).toBe(false);
        seen.add(r.id);
      }
      const times = page.rows.map((r) => r.at.getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      cursor = page.next ?? undefined;
      pages += 1;
    } while (cursor && pages < 20);
    const total = await f.admin.query(
      `SELECT count(*)::int AS n FROM gate_event WHERE building_id = $1 AND result = 'TURNED_AWAY'`,
      [ID.buildingA],
    );
    expect(seen.size).toBe(total.rows[0].n);
    expect(pages).toBeGreaterThan(1);
  });

  it('exports CSV with formulas neutralised, and audits the export', async () => {
    await f.admin.query(`UPDATE gate SET name = '=HYPERLINK("x")' WHERE id = $1`, [ID.gateA]);
    try {
      await gate.turnAway(guard, {
        clientEventId: randomUUID(),
        gateId: ID.gateA,
        plate: 'MH12CS0001',
      });
      const exports = async () =>
        (
          await f.admin.query(
            `SELECT count(*)::int AS n FROM audit_log WHERE action = 'log.exported' AND actor_id = $1`,
            [ID.mgrA],
          )
        ).rows[0].n as number;
      const before = await exports();
      const { csv, truncated } = await building.exportLog(mgr, { result: 'TURNED_AWAY' });
      expect(truncated).toBe(false);
      const lines = csv.trim().split('\r\n');
      expect(lines[0]).toBe('time,direction,plate,company,result,reason,flagged,gate,sent_later');
      const row = lines.find((l) => l.includes('MH12CS0001'))!;
      expect(row).toContain(`"'=HYPERLINK(""x"")"`);
      expect(await exports()).toBe(before + 1);
      // A company admin may export their own slice.
      expect((await building.exportLog(admin1, {})).csv).not.toContain('MH12LG0002');
      await rejects(building.exportLog(guard, {}), 'forbidden');
    } finally {
      await f.admin.query(`UPDATE gate SET name = 'Main gate A' WHERE id = $1`, [ID.gateA]);
    }
  });
});

describe('an entry that was sent long after it happened', () => {
  it('says how much later, in the log and in the file; one that came at once says nothing', async () => {
    const MIN = 60_000;
    const late = ['MH12SL0001', 'MH12SL0002', 'MH12SL0003'] as const;
    const minutes = [185, 40, 14];
    const online = 'MH12SL0004';
    await gate.batch(
      guard,
      late.map((plate, i) => ({
        clientEventId: randomUUID(),
        gateId: ID.gateA,
        direction: 'OUT' as const,
        plate,
        occurredAt: new Date(Date.now() - minutes[i]! * MIN),
      })),
    );
    await gate.record(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'OUT',
      plate: online,
    });
    const rows = (await building.log(mgr, { flaggedOnly: true })).rows;
    const of = (plate: string) => rows.find((r) => r.plate === plate)!.sentLater;
    expect([...late, online].map(of)).toEqual(['sent 3 h later', 'sent 40 min later', null, null]); // prettier-ignore
    const { csv } = await building.exportLog(mgr, {});
    const line = (plate: string) => csv.split('\r\n').find((l) => l.includes(plate))!;
    expect(line(late[0])).toMatch(/,sent 3 h later$/);
    expect(line(online)).toMatch(/,$/);
  });
});

describe('an export that reaches the cap (AC-LOG-4)', () => {
  const csvRows = (csv: string) => csv.trim().split('\r\n').slice(1);

  it('says so before the download and in the file, and a narrower range is complete', async () => {
    // one a minute from midnight on 2 March 2026: one more than the cap in total, far fewer on the first day
    await f.admin.query(
      `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, occurred_at)
       SELECT gen_random_uuid(), $1, $2, 'MH12EX0001', 'OUT', 'AUTO_CLOSED', 'AUTO_CLOSE',
              timestamptz '2026-03-02 00:00+05:30' + make_interval(mins => g)
         FROM generate_series(0, $3::int) g`,
      [ID.buildingA, ID.gateA, EXPORT_MAX],
    );
    try {
      const all = { result: 'AUTO_CLOSED', fromDay: '2026-03-01', toDay: '2026-03-10' } as const;
      expect(await building.exportIsCut(mgr, all)).toBe(true);
      const cut = await building.exportLog(mgr, all);
      expect(cut.truncated).toBe(true);
      const rows = csvRows(cut.csv);
      expect(rows).toHaveLength(EXPORT_MAX + 1);
      expect(rows.at(-1)).toContain(`Stopped at ${EXPORT_MAX} rows`);
      expect(rows.at(-1)).toContain('2026-03-02T00:01:00+05:30'); // the oldest row that is in the file

      const day = { ...all, toDay: '2026-03-02' };
      expect(await building.exportIsCut(mgr, day)).toBe(false);
      const whole = await building.exportLog(mgr, day);
      expect(whole.truncated).toBe(false);
      expect(csvRows(whole.csv)).toHaveLength(24 * 60);
      // The day that was asked for is the day in the file: building time with its offset, not UTC.
      expect(csvRows(whole.csv).every((r) => /^2026-03-02T[\d:]{8}\+05:30,/.test(r))).toBe(true);

      // Exactly the cap is complete. Another company's admin has none of these events.
      await f.admin.query(
        `DELETE FROM gate_event WHERE plate_norm = 'MH12EX0001' AND occurred_at = '2026-03-02 00:00+05:30'`,
      );
      expect(await building.exportIsCut(mgr, all)).toBe(false);
      expect((await building.exportLog(mgr, all)).truncated).toBe(false);
      expect(await building.exportIsCut(admin1, all)).toBe(false);
      await rejects(building.exportIsCut(guard, all), 'forbidden');
    } finally {
      await f.admin.query(`DELETE FROM gate_event WHERE plate_norm = 'MH12EX0001'`);
    }
  });
});

describe('parseLogFilter', () => {
  it('keeps good values and drops everything else', () => {
    expect(
      parseLogFilter({
        from: '2026-12-01',
        to: '2026-12-22',
        company: ID.companyA1,
        result: 'DENIED',
        flagged: '1',
        plate: ' mh 12 ab-1234 ',
      }),
    ).toMatchObject({
      plate: 'MH12AB1234',
      fromDay: '2026-12-01',
      toDay: '2026-12-22',
      companyId: ID.companyA1,
      result: 'DENIED',
      flaggedOnly: true,
    });
    const junk = parseLogFilter({
      from: 'yesterday',
      to: '2026-13-99x',
      company: "'; drop",
      result: 'ALL',
      flagged: 'yes',
      plate: "-- '",
    });
    expect(junk).toEqual({});
  });
});

describe('zonedDayBound (known issue 26: one time zone per building)', () => {
  it('uses the building time zone, not a fixed offset', () => {
    expect(zonedDayBound('2026-12-01', 'Asia/Kolkata', 'start').toISOString()).toBe(
      '2026-11-30T18:30:00.000Z',
    );
    expect(zonedDayBound('2026-12-01', 'Asia/Kolkata', 'end').toISOString()).toBe(
      '2026-12-01T18:29:59.999Z',
    );
    expect(zonedDayBound('2026-12-01', 'Europe/London', 'start').toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    expect(zonedDayBound('2026-07-01', 'Europe/London', 'start').toISOString()).toBe(
      '2026-06-30T23:00:00.000Z',
    );
    expect(zonedDayBound('2026-12-01', 'America/New_York', 'end').toISOString()).toBe(
      '2026-12-02T04:59:59.999Z',
    );
  });
  it('falls back to India for a zone it does not know', () => {
    expect(zonedDayBound('2026-12-01', 'Not/AZone', 'start').toISOString()).toBe(
      '2026-11-30T18:30:00.000Z',
    );
  });
});
