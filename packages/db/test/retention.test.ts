import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  retentionApprovalTokens,
  retentionAudit,
  retentionEvents,
  retentionImports,
  retentionNotifications,
  retentionRequests,
  retentionSignIn,
  retentionSyncIssues,
  retentionVehicles,
  retentionVisitors,
} from '../src/index';
import { env } from './helpers';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/**
 * AC-RET-1 (doc 03 section 7). Each rule is checked on both sides of its period: the row just past it goes, the row
 * just inside it stays, and nothing else changes. Old rows are made by the superuser with old timestamps.
 */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 3 });
const db = createDb(env('DATABASE_URL_WORKER'), { poolMax: 3 });
const auditUrl = env('DATABASE_URL_AUDIT_RETENTION');

const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
  (await admin.query<T>(sql, params)).rows[0];
const exists = async (table: string, id: string) =>
  (await admin.query(`SELECT 1 FROM "${table}" WHERE id = $1`, [id])).rowCount === 1;

async function addEvent(
  age: string,
  opts: { building?: string; gate?: string; vehicle?: string; plate?: string } = {},
): Promise<string> {
  const row = await one<{ id: string }>(
    `INSERT INTO gate_event (client_event_id, building_id, gate_id, vehicle_id, plate_norm, direction, result,
                             reason_code, occurred_at)
     VALUES ($1,$2,$3,$4,$5,'IN','ALLOWED','REG_ACTIVE_OK', now() - $6::interval) RETURNING id`,
    [
      randomUUID(),
      opts.building ?? ID.buildingA,
      opts.gate ?? ID.gateA,
      opts.vehicle ?? null,
      opts.plate ?? 'MH12RT0001',
      age,
    ],
  );
  return row!.id;
}

async function addRead(
  event: string | null,
  age: string,
  imageKey: string | null,
): Promise<string> {
  const row = await one<{ id: string }>(
    `INSERT INTO plate_read (building_id, gate_event_id, image_key, text_read, created_at, delete_after)
     VALUES ($1,$2,$3,'MH12RT0001', now() - $4::interval, now() + interval '1 day') RETURNING id`,
    [ID.buildingA, event, imageKey, age],
  );
  return row!.id;
}

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await db.disconnect();
});

describe('gate events: the building setting, 12 months by default', () => {
  const PAST = '12 months 2 days';
  const INSIDE = '11 months 27 days';

  it('deletes events past the period and keeps the rest, the counters and longer settings', async () => {
    await admin.query('UPDATE building SET event_retention_months = 24 WHERE id = $1', [
      ID.buildingB,
    ]);
    const old = await addEvent(PAST);
    const inside = await addEvent(INSIDE);
    const parked = await addEvent(PAST, { plate: 'MH12RT0002' });
    await admin.query(
      `INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, since)
       VALUES ($1,'MH12RT0002',$2, now() - $3::interval)`,
      [ID.buildingA, parked, PAST],
    );
    const otherBuilding = await addEvent(PAST, { building: ID.buildingB, gate: ID.gateB });
    const oldRead = await addRead(old, PAST, null);
    const looseRead = await addRead(null, PAST, null);
    const readWithPhoto = await addRead(old, PAST, 'building/a/retention-test.jpg');
    const insideRead = await addRead(inside, INSIDE, null);
    const counters = () =>
      one(
        `SELECT b.inside_total, (SELECT sum(inside_count)::int FROM company_occupancy) AS companies,
                (SELECT count(*)::int FROM vehicle_inside) AS inside
           FROM building_occupancy b WHERE b.building_id = $1`,
        [ID.buildingA],
      );
    const before = await counters();

    expect((await retentionEvents(db)).events).toBeGreaterThanOrEqual(1);

    expect(await exists('gate_event', old)).toBe(false);
    expect(await exists('gate_event', inside)).toBe(true);
    // a vehicle still inside keeps its entry: deleting it would cascade into vehicle_inside and skew the counters
    expect(await exists('gate_event', parked)).toBe(true);
    expect(await exists('gate_event', otherBuilding)).toBe(true); // that building keeps 24 months
    expect(await counters()).toEqual(before);
    for (const id of Object.values(ROWS.gate_event!))
      expect(await exists('gate_event', id)).toBe(true);
    // the plate text of a deleted event goes with it; a row that still points at a photo waits for the photo job
    expect(await exists('plate_read', oldRead)).toBe(false);
    expect(await exists('plate_read', looseRead)).toBe(false);
    expect(await exists('plate_read', readWithPhoto)).toBe(true);
    expect(await exists('plate_read', insideRead)).toBe(true);
    const audit = await one(
      `SELECT actor_kind, (detail->>'count')::int AS n FROM audit_log
        WHERE action = 'retention.events' AND building_id = $1 ORDER BY id DESC LIMIT 1`,
      [ID.buildingA],
    );
    expect(audit).toEqual({ actor_kind: 'SYSTEM', n: 1 });
  });

  it('a second run deletes nothing', async () => {
    expect((await retentionEvents(db)).events).toBe(0);
  });
});

describe('visitor contact details: 90 days after the pass ends', () => {
  async function addPass(endedDaysAgo: number) {
    const tag = randomUUID();
    const pass = await one<{ id: string }>(
      `INSERT INTO visitor_pass (building_id, company_id, visitor_name, visitor_phone, visitor_email, code_hmac,
                                 token_hash, valid_from, valid_to, status)
       VALUES ($1,$2,'Visitor','+910000000002','visitor@example.com',$3,$3,
               now() - make_interval(days => $4::int) - interval '1 hour', now() - make_interval(days => $4::int),
               'EXPIRED')
       RETURNING id`,
      [ID.buildingA, ID.companyA1, tag, endedDaysAgo],
    );
    const note = await one<{ id: string }>(
      `INSERT INTO notification (building_id, visitor_pass_id, channel, recipient_address, template)
       VALUES ($1,$2,'EMAIL','visitor@example.com','pass.created') RETURNING id`,
      [ID.buildingA, pass!.id],
    );
    return { pass: pass!.id, note: note!.id };
  }
  const contact = (id: string) =>
    one('SELECT visitor_name, visitor_phone, visitor_email FROM visitor_pass WHERE id = $1', [id]);
  const address = async (id: string) =>
    (await one('SELECT recipient_address FROM notification WHERE id = $1', [id]))!
      .recipient_address as string;

  it('blanks phone and email, and the copy on the messages, keeping the pass', async () => {
    const old = await addPass(91);
    const inside = await addPass(89);

    expect((await retentionVisitors(db)).passes).toBeGreaterThanOrEqual(1);

    expect(await contact(old.pass)).toEqual({
      visitor_name: 'Visitor',
      visitor_phone: null,
      visitor_email: null,
    });
    expect(await address(old.note)).toBe('[removed]');
    expect(await contact(inside.pass)).toMatchObject({
      visitor_phone: '+910000000002',
      visitor_email: 'visitor@example.com',
    });
    expect(await address(inside.note)).toBe('visitor@example.com');
    expect((await retentionVisitors(db)).passes).toBe(0);
  });
});

describe('message bodies: 30 days', () => {
  async function addMessage(channel: 'INBOX' | 'EMAIL', ageDays: number) {
    const row = await one<{ id: string }>(
      `INSERT INTO notification (building_id, user_id, channel, recipient_address, template, body_rendered, status,
                                 created_at)
       VALUES ($1,$2,$3,'admin.a1@example.com','request.new',E'Subject\\n\\nText','SENT',
               now() - make_interval(days => $4::int)) RETURNING id`,
      [ID.buildingA, ID.adminA1, channel, ageDays],
    );
    return row!.id;
  }
  const message = (id: string) =>
    one('SELECT body_rendered, recipient_address, status FROM notification WHERE id = $1', [id]);

  it('blanks old bodies and nothing else; the inbox says the text was removed', async () => {
    const oldMail = await addMessage('EMAIL', 31);
    const oldInbox = await addMessage('INBOX', 31);
    const inside = await addMessage('EMAIL', 29);

    expect((await retentionNotifications(db)).blanked).toBeGreaterThanOrEqual(2);

    expect(await message(oldMail)).toEqual({
      body_rendered: null,
      recipient_address: 'admin.a1@example.com',
      status: 'SENT',
    });
    expect((await message(oldInbox))!.body_rendered).toBe(
      'Message removed\n\nThe text of this message was deleted after 30 days.',
    );
    expect((await message(inside))!.body_rendered).toBe('Subject\n\nText');
    expect((await retentionNotifications(db)).blanked).toBe(0);
  });
});

describe('inactive vehicles: 90 days after deactivation', () => {
  async function addVehicle(plate: string, active: boolean, deactivatedDaysAgo: number | null) {
    const row = await one<{ id: string }>(
      `INSERT INTO vehicle (building_id, company_id, plate_norm, active, created_at)
       VALUES ($1,$2,$3,$4, now() - interval '2 years') RETURNING id`,
      [ID.buildingA, ID.companyA1, plate, active],
    );
    // the trigger stamps now() on insert; this backdates it (NULL stays NULL)
    if (!active)
      await admin.query(
        `UPDATE vehicle SET deactivated_at = now() - make_interval(days => $2::int) WHERE id = $1`,
        [row!.id, deactivatedDaysAgo],
      );
    return row!.id;
  }

  it('deletes only vehicles switched off more than 90 days ago, and keeps their gate history', async () => {
    const old = await addVehicle('MH12RV0001', false, 91);
    const inside = await addVehicle('MH12RV0002', false, 89);
    const active = await addVehicle('MH12RV0003', true, null);
    // switched off before the timestamp existed (known issue 11): read as old
    const legacy = await addVehicle('MH12RV0004', false, null);
    const event = await addEvent('1 day', { vehicle: old, plate: 'MH12RV0001' });

    expect((await retentionVehicles(db)).vehicles).toBeGreaterThanOrEqual(2);

    expect(await exists('vehicle', old)).toBe(false);
    expect(await exists('vehicle', legacy)).toBe(false);
    expect(await exists('vehicle', inside)).toBe(true);
    expect(await exists('vehicle', active)).toBe(true);
    for (const id of Object.values(ROWS.vehicle!)) expect(await exists('vehicle', id)).toBe(true);
    expect(
      await one('SELECT vehicle_id, plate_norm FROM gate_event WHERE id = $1', [event]),
    ).toEqual({ vehicle_id: null, plate_norm: 'MH12RV0001' });
  });
});

describe('CSV import staging: 1 hour', () => {
  it('deletes checks older than an hour, committed or not', async () => {
    const add = async (minutes: number, status: string) =>
      (await one<{ id: string }>(
        `INSERT INTO csv_import (building_id, company_id, status, created_at, expires_at)
         VALUES ($1,$2,$3, now() - make_interval(mins => $4::int),
                 now() - make_interval(mins => $4::int) + interval '1 hour')
         RETURNING id`,
        [ID.buildingA, ID.companyA1, status, minutes],
      ))!.id;
    const oldDry = await add(61, 'DRY_RUN');
    const oldDone = await add(61, 'COMMITTED');
    const inside = await add(59, 'DRY_RUN');

    expect((await retentionImports(db)).imports).toBeGreaterThanOrEqual(2);

    expect(await exists('csv_import', oldDry)).toBe(false);
    expect(await exists('csv_import', oldDone)).toBe(false);
    expect(await exists('csv_import', inside)).toBe(true);
    for (const id of Object.values(ROWS.csv_import!))
      expect(await exists('csv_import', id)).toBe(true);
  });
});

describe('audit rows: 24 months, through the audit_retention role', () => {
  it('deletes rows past 24 months and rows left by a gone building, and nothing newer', async () => {
    const ghost = randomUUID();
    await admin.query(
      `INSERT INTO audit_log (building_id, actor_kind, action, at, detail) VALUES
        ($1,'SYSTEM','test.ret', now() - interval '24 months 2 days', '{"label":"ret_old"}'),
        ($1,'SYSTEM','test.ret', now() - interval '23 months 27 days','{"label":"ret_inside"}'),
        (NULL,'SYSTEM','test.ret', now() - interval '25 months',      '{"label":"ret_old_none"}'),
        (NULL,'SYSTEM','test.ret', now() - interval '3 days',         '{"label":"ret_none"}'),
        ($2,'SYSTEM','test.ret', now() - interval '2 days',           '{"label":"ret_ghost_old"}'),
        ($2,'SYSTEM','test.ret', now() - interval '1 hour',           '{"label":"ret_ghost_new"}')`,
      [ID.buildingA, ghost],
    );

    expect((await retentionAudit(db, auditUrl)).auditRows).toBeGreaterThanOrEqual(3);

    const left = await admin.query<{ label: string }>(
      `SELECT detail->>'label' AS label FROM audit_log WHERE action LIKE 'test.%'`,
    );
    const labels = left.rows.map((r) => r.label);
    expect(labels).not.toContain('ret_old');
    expect(labels).not.toContain('ret_old_none');
    expect(labels).not.toContain('ret_ghost_old');
    expect(labels).toEqual(
      expect.arrayContaining(['ret_inside', 'ret_none', 'ret_ghost_new', 'A', 'B', 'none']),
    );
  });
});

describe('sign-in data, approval links, requests and sync issues', () => {
  const add = async (sql: string, params: unknown[]) =>
    (await one<{ id: string }>(`${sql} RETURNING id`, params))!.id;
  const lastAudit = (action: string, building: string | null) =>
    one<{ detail: Record<string, number> }>(
      `SELECT detail FROM audit_log WHERE action = $1 AND building_id IS NOT DISTINCT FROM $2::uuid
        ORDER BY id DESC LIMIT 1`,
      [action, building],
    );

  it('deletes sessions and links 30 days after they end, codes after a day, and records counts only', async () => {
    const session = (ends: string, revoked: string | null) =>
      add(
        `INSERT INTO session (user_id, token_hash, expires_at, revoked_at)
         VALUES ($1,$2, now() + $3::interval, now() + $4::interval)`,
        [ID.guardA, randomUUID(), ends, revoked],
      );
    const code = (ends: string) =>
      add(
        `INSERT INTO otp_challenge (user_id, code_hash, expires_at) VALUES ($1,'x', now() + $2::interval)`,
        [ID.guardA, ends],
      );
    const link = (ends: string, used: string | null) =>
      add(
        `INSERT INTO auth_token (kind, token_hash, user_id, building_id, expires_at, used_at)
         VALUES ('PASSWORD_RESET',$1,$2,$3, now() + $4::interval, now() + $5::interval)`,
        [randomUUID(), ID.guardA, ID.buildingA, ends, used],
      );
    const gone = {
      session: [await session('-31 days', null), await session('5 days', '-31 days')],
      otp_challenge: [await code('-25 hours')],
      auth_token: [await link('-31 days', null), await link('5 days', '-31 days')],
    };
    const kept = {
      session: [await session('-29 days', null), await session('5 days', null)],
      otp_challenge: [await code('-23 hours'), await code('5 minutes')],
      auth_token: [await link('-29 days', null), await link('5 days', null)],
    };
    expect(await retentionSignIn(db)).toEqual({ sessions: 2, codes: 1, links: 2 });
    for (const [table, ids] of Object.entries(gone))
      for (const id of ids) expect(await exists(table, id), table).toBe(false);
    for (const [table, ids] of Object.entries(kept))
      for (const id of ids) expect(await exists(table, id), table).toBe(true);
    expect((await lastAudit('retention.sign_in', null))!.detail).toEqual({
      sessions: 2,
      codes: 1,
      links: 2,
    });
    expect(await retentionSignIn(db)).toEqual({ sessions: 0, codes: 0, links: 0 });
  });

  const request = (status: string, age: string, building: string = ID.buildingA) =>
    add(
      `INSERT INTO access_request (building_id, company_id, plate_norm, status, created_at, deadline_at, hard_deadline_at)
       VALUES ($1,$2,$3,$4, now() - $5::interval, now() - $5::interval + interval '5 minutes',
               now() - $5::interval + interval '30 minutes')`,
      [
        building,
        building === ID.buildingA ? ID.companyA1 : ID.companyB1,
        `MH12RQ${Math.floor(1000 + Math.random() * 9000)}`,
        status,
        age,
      ],
    );

  it('deletes approval links 30 days after they end or were used; the request stays', async () => {
    const parent = await request('APPROVED', '40 days');
    const link = (ends: string, used: string | null) =>
      add(
        `INSERT INTO approval_token (building_id, access_request_id, token_hash, channel, expires_at, used_at)
         VALUES ($1,$2,$3,'EMAIL', now() + $4::interval, now() + $5::interval)`,
        [ID.buildingA, parent, randomUUID(), ends, used],
      );
    const old = await link('-31 days', null);
    const used = await link('1 day', '-31 days');
    const recent = await link('-29 days', null);
    expect(await retentionApprovalTokens(db)).toEqual({ approvalLinks: 2 });
    expect(await exists('approval_token', old)).toBe(false);
    expect(await exists('approval_token', used)).toBe(false);
    expect(await exists('approval_token', recent)).toBe(true);
    expect(await exists('access_request', parent)).toBe(true);
    expect((await lastAudit('retention.approval_links', ID.buildingA))!.detail).toEqual({
      count: 2,
    });
  });

  it('deletes closed requests and resolved sync issues past the building period, never open ones', async () => {
    await admin.query('UPDATE building SET event_retention_months = 12 WHERE id = $1', [
      ID.buildingA,
    ]);
    await admin.query('UPDATE building SET event_retention_months = 24 WHERE id = $1', [
      ID.buildingB,
    ]);
    const PAST = '12 months 2 days';
    const INSIDE = '11 months 27 days';
    const old = await request('EXPIRED', PAST);
    const inside = await request('EXPIRED', INSIDE);
    const open = await request('PENDING', PAST);
    const longer = await request('EXPIRED', PAST, ID.buildingB);
    const pointedAt = await request('APPROVED', PAST);
    const event = await addEvent(INSIDE);
    await admin.query('UPDATE gate_event SET access_request_id = $1 WHERE id = $2', [
      pointedAt,
      event,
    ]);
    expect(await retentionRequests(db)).toEqual({ requests: 1 });
    expect(await exists('access_request', old)).toBe(false);
    for (const id of [inside, open, longer, pointedAt])
      expect(await exists('access_request', id)).toBe(true);
    expect((await lastAudit('retention.requests', ID.buildingA))!.detail).toEqual({ count: 1 });

    const issue = (resolved: string | null) =>
      add(
        `INSERT INTO gate_sync_issue (building_id, kind, created_at, resolved_at)
         VALUES ($1,'TOO_OLD', now() - interval '20 months', now() - $2::interval)`,
        [ID.buildingA, resolved],
      );
    const done = await issue(PAST);
    const recent = await issue(INSIDE);
    const unresolved = await issue(null);
    expect(await retentionSyncIssues(db)).toEqual({ syncIssues: 1 });
    expect(await exists('gate_sync_issue', done)).toBe(false);
    expect(await exists('gate_sync_issue', recent)).toBe(true);
    expect(await exists('gate_sync_issue', unresolved)).toBe(true);
    expect((await lastAudit('retention.sync_issues', ID.buildingA))!.detail).toEqual({ count: 1 });
  });
});
