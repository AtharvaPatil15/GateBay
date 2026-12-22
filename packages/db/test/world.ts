import type pg from 'pg';

/**
 * Deterministic synthetic test world (doc 06: all data is generated, emails use example.com,
 * phone numbers are deliberately invalid, plates are made up).
 *
 * Two buildings in two different sandboxes, so "sandbox A cannot see sandbox B" is the same boundary
 * as "building A cannot see building B". Building A has two companies, so the "other company, same
 * building" boundary is covered too.
 */
export const u = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const ID = {
  sandboxA: u(1),
  sandboxB: u(2),
  orgA: u(11),
  orgB: u(12),
  buildingA: u(21),
  buildingB: u(22),
  gateA: u(31),
  gateB: u(32),
  companyA1: u(41),
  companyA2: u(42),
  companyB1: u(43),
  mgrA: u(51),
  guardA: u(52),
  adminA1: u(53),
  adminA2: u(54),
  mgrB: u(55),
  pa: u(56),
  deviceA: u(61),
  deviceB: u(62),
} as const;

/** Label to id for every fixture row, per table. Labels are what the matrix expectations are written in. */
export const ROWS: Record<string, Record<string, string>> = {
  sandbox: { A: ID.sandboxA, B: ID.sandboxB },
  organisation: { A: ID.orgA, B: ID.orgB },
  building: { A: ID.buildingA, B: ID.buildingB },
  gate: { A: ID.gateA, B: ID.gateB },
  company: { A1: ID.companyA1, A2: ID.companyA2, B1: ID.companyB1 },
  user: {
    mgrA: ID.mgrA,
    guardA: ID.guardA,
    adminA1: ID.adminA1,
    adminA2: ID.adminA2,
    mgrB: ID.mgrB,
    pa: ID.pa,
  },
  membership: {
    mgrA: u(191),
    guardA: u(192),
    adminA1: u(193),
    adminA2: u(194),
    mgrB: u(195),
    pa: u(196),
  },
  guard_device: { A: ID.deviceA, B: ID.deviceB },
  session: {
    mgrA: u(161),
    guardA: u(162),
    adminA1: u(163),
    adminA2: u(164),
    mgrB: u(165),
    pa: u(166),
  },
  otp_challenge: {
    mgrA: u(171),
    guardA: u(172),
    adminA1: u(173),
    adminA2: u(174),
    mgrB: u(175),
    pa: u(176),
  },
  auth_token: { A: u(181), B: u(182) },
  vehicle: { A1: u(71), A2: u(72), B1: u(73) },
  company_occupancy: { A1: ID.companyA1, A2: ID.companyA2, B1: ID.companyB1 },
  visitor_pass: { A1: u(81), A2: u(82), B1: u(83) },
  access_request: { A1: u(91), A2: u(92), B1: u(93) },
  approval_token: { A1: u(101), A2: u(102), B1: u(103) },
  gate_event: { A1: u(111), A2: u(112), B1: u(113) },
  building_occupancy: { A: ID.buildingA, B: ID.buildingB },
  vehicle_inside: { A1: 'MH12AB1001', A2: 'MH12AB1002', B1: 'MH14CD2001' },
  gate_sync_issue: { A: u(151), B: u(152) },
  plate_read: { A: u(121), B: u(122) },
  notification: { A1: u(131), A2: u(132), B1: u(133) },
  blocklist_entry: { A: u(141), B: u(142) },
  csv_import: { A1: u(151), A2: u(152), B1: u(153) },
};

const NOW_PLUS = (h: number) => `now() + interval '${h} hours'`;

/** Inserts the world with a superuser connection (which bypasses RLS). Idempotent: wipes first. */
export async function buildWorld(admin: pg.Pool): Promise<void> {
  const q = (text: string, params: unknown[] = []) => admin.query(text, params);
  await wipeWorld(admin);

  for (const [label, id] of Object.entries(ROWS.sandbox!)) {
    await q(
      `INSERT INTO sandbox (id, expires_at, hard_expires_at, created_ip_bucket) VALUES ($1, ${NOW_PLUS(24)}, ${NOW_PLUS(72)}, $2)`,
      [id, `bucket-${label}`],
    );
  }
  await q(
    `INSERT INTO organisation (id, name, sandbox_id) VALUES ($1,'Acme Estates A',$2),($3,'Acme Estates B',$4)`,
    [ID.orgA, ID.sandboxA, ID.orgB, ID.sandboxB],
  );
  await q(
    `INSERT INTO building (id, organisation_id, name) VALUES ($1,$2,'Tower A'),($3,$4,'Tower B')`,
    [ID.buildingA, ID.orgA, ID.buildingB, ID.orgB],
  );
  await q(
    `INSERT INTO gate (id, building_id, name) VALUES ($1,$2,'Main gate A'),($3,$4,'Main gate B')`,
    [ID.gateA, ID.buildingA, ID.gateB, ID.buildingB],
  );
  // The occupancy rows come from the company trigger.
  await q(
    `INSERT INTO company (id, building_id, name, bay_limit) VALUES ($1,$2,'Brightpath Labs',10),($3,$2,'Northwind Traders',5),($4,$5,'Cobalt Works',8)`,
    [ID.companyA1, ID.buildingA, ID.companyA2, ID.companyB1, ID.buildingB],
  );

  const users: [string, string, string | null][] = [
    [ID.mgrA, 'mgr.a@example.com', ID.sandboxA],
    [ID.guardA, 'guard.a@example.com', ID.sandboxA],
    [ID.adminA1, 'admin.a1@example.com', ID.sandboxA],
    [ID.adminA2, 'admin.a2@example.com', ID.sandboxA],
    [ID.mgrB, 'mgr.b@example.com', ID.sandboxB],
    [ID.pa, 'platform@example.com', null],
  ];
  for (const [id, email, sandbox] of users) {
    await q(
      `INSERT INTO "user" (id, email, display_name, password_hash, status, sandbox_id, phone_e164)
       VALUES ($1,$2,$3,'not-a-real-hash','ACTIVE',$4,'+910000000001')`,
      [id, email, email.split('@')[0], sandbox],
    );
  }
  const m = ROWS.membership!;
  await q(
    `INSERT INTO membership (id, user_id, building_id, company_id, role) VALUES
     ($1,$2,$3,NULL,'building_manager'),($4,$5,$3,NULL,'guard'),($6,$7,$3,$8,'company_admin'),
     ($9,$10,$3,$11,'company_admin'),($12,$13,$14,NULL,'building_manager'),($15,$16,NULL,NULL,'platform_admin')`,
    [
      m.mgrA,
      ID.mgrA,
      ID.buildingA,
      m.guardA,
      ID.guardA,
      m.adminA1,
      ID.adminA1,
      ID.companyA1,
      m.adminA2,
      ID.adminA2,
      ID.companyA2,
      m.mgrB,
      ID.mgrB,
      ID.buildingB,
      m.pa,
      ID.pa,
    ],
  );
  await q(
    `INSERT INTO guard_device (id, building_id, label, key_hmac) VALUES ($1,$2,'Gate phone A','key-a'),($3,$4,'Gate phone B','key-b')`,
    [ID.deviceA, ID.buildingA, ID.deviceB, ID.buildingB],
  );

  const s = ROWS.session!;
  const sessions: [string, string, string | null, string | null][] = [
    [s.mgrA!, ID.mgrA, null, ID.buildingA],
    [s.guardA!, ID.guardA, ID.deviceA, ID.buildingA],
    [s.adminA1!, ID.adminA1, null, ID.buildingA],
    [s.adminA2!, ID.adminA2, null, ID.buildingA],
    [s.mgrB!, ID.mgrB, null, ID.buildingB],
    [s.pa!, ID.pa, null, null],
  ];
  for (const [id, user, device, building] of sessions) {
    await q(
      `INSERT INTO session (id, user_id, device_id, active_building_id, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5,${NOW_PLUS(8)})`,
      [id, user, device, building, `session-${id}`],
    );
  }
  const o = ROWS.otp_challenge!;
  for (const [label, user] of [
    ['mgrA', ID.mgrA],
    ['guardA', ID.guardA],
    ['adminA1', ID.adminA1],
    ['adminA2', ID.adminA2],
    ['mgrB', ID.mgrB],
    ['pa', ID.pa],
  ] as const) {
    await q(
      `INSERT INTO otp_challenge (id, user_id, code_hash, expires_at) VALUES ($1,$2,'x',${NOW_PLUS(1)})`,
      [o[label], user],
    );
  }
  await q(
    `INSERT INTO auth_token (id, kind, token_hash, user_id, building_id, expires_at) VALUES
    ($1,'INVITATION','invite-a',$2,$3,${NOW_PLUS(48)}),($4,'PASSWORD_RESET','reset-b',$5,$6,${NOW_PLUS(1)})`,
    [ROWS.auth_token!.A, ID.adminA1, ID.buildingA, ROWS.auth_token!.B, ID.mgrB, ID.buildingB],
  );

  const v = ROWS.vehicle!;
  await q(
    `INSERT INTO vehicle (id, building_id, company_id, plate_norm) VALUES
    ($1,$2,$3,'MH12AB1001'),($4,$2,$5,'MH12AB1002'),($6,$7,$8,'MH14CD2001')`,
    [v.A1, ID.buildingA, ID.companyA1, v.A2, ID.companyA2, v.B1, ID.buildingB, ID.companyB1],
  );
  const p = ROWS.visitor_pass!;
  await q(
    `INSERT INTO visitor_pass (id, building_id, company_id, visitor_name, code_hmac, token_hash, valid_from, valid_to) VALUES
    ($1,$2,$3,'Asha','code-a1','tok-a1',now(),${NOW_PLUS(4)}),($4,$2,$5,'Ravi','code-a2','tok-a2',now(),${NOW_PLUS(4)}),
    ($6,$7,$8,'Meera','code-b1','tok-b1',now(),${NOW_PLUS(4)})`,
    [p.A1, ID.buildingA, ID.companyA1, p.A2, ID.companyA2, p.B1, ID.buildingB, ID.companyB1],
  );
  const r = ROWS.access_request!;
  await q(
    `INSERT INTO access_request (id, building_id, company_id, plate_norm, deadline_at, hard_deadline_at) VALUES
    ($1,$2,$3,'MH12ZZ0001',${NOW_PLUS(1)},${NOW_PLUS(2)}),($4,$2,$5,'MH12ZZ0002',${NOW_PLUS(1)},${NOW_PLUS(2)}),
    ($6,$7,$8,'MH14ZZ0003',${NOW_PLUS(1)},${NOW_PLUS(2)})`,
    [r.A1, ID.buildingA, ID.companyA1, r.A2, ID.companyA2, r.B1, ID.buildingB, ID.companyB1],
  );
  const t = ROWS.approval_token!;
  await q(
    `INSERT INTO approval_token (id, building_id, access_request_id, recipient_user_id, token_hash, channel, expires_at) VALUES
    ($1,$2,$3,$4,'appr-a1','EMAIL',${NOW_PLUS(1)}),($5,$2,$6,$7,'appr-a2','EMAIL',${NOW_PLUS(1)}),
    ($8,$9,$10,$11,'appr-b1','EMAIL',${NOW_PLUS(1)})`,
    [
      t.A1,
      ID.buildingA,
      r.A1,
      ID.adminA1,
      t.A2,
      r.A2,
      ID.adminA2,
      t.B1,
      ID.buildingB,
      r.B1,
      ID.mgrB,
    ],
  );
  const e = ROWS.gate_event!;
  await q(
    `INSERT INTO gate_event (id, client_event_id, building_id, gate_id, vehicle_id, plate_norm, direction, result, reason_code, occurred_at) VALUES
    ($1,$2,$3,$4,$5,'MH12AB1001','IN','ALLOWED','REG_ACTIVE_OK',now()),
    ($6,$7,$3,$4,$8,'MH12AB1002','IN','ALLOWED','REG_ACTIVE_OK',now()),
    ($9,$10,$11,$12,$13,'MH14CD2001','IN','ALLOWED','REG_ACTIVE_OK',now())`,
    [
      e.A1,
      u(211),
      ID.buildingA,
      ID.gateA,
      v.A1,
      e.A2,
      u(212),
      v.A2,
      e.B1,
      u(213),
      ID.buildingB,
      ID.gateB,
      v.B1,
    ],
  );
  const vi = ROWS.vehicle_inside!;
  await q(
    `INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, company_id, company_counted, since) VALUES
    ($1,$2,$3,$4,true,now()),($1,$5,$6,$7,true,now()),($8,$9,$10,$11,true,now())`,
    [
      ID.buildingA,
      vi.A1,
      e.A1,
      ID.companyA1,
      vi.A2,
      e.A2,
      ID.companyA2,
      ID.buildingB,
      vi.B1,
      e.B1,
      ID.companyB1,
    ],
  );
  const si = ROWS.gate_sync_issue!;
  await q(
    `INSERT INTO gate_sync_issue (id, building_id, kind, plate_norm) VALUES ($1,$2,'TOO_OLD','MH12AB1001'),($3,$4,'TOO_OLD','MH14CD2001')`,
    [si.A, ID.buildingA, si.B, ID.buildingB],
  );
  const pr = ROWS.plate_read!;
  await q(
    `INSERT INTO plate_read (id, building_id, gate_event_id, image_key, text_read, confidence, delete_after) VALUES
    ($1,$2,$3,'building/a/1.jpg','MH12AB1001',0.9,${NOW_PLUS(24)}),($4,$5,$6,'building/b/1.jpg','MH14CD2001',0.8,${NOW_PLUS(24)})`,
    [pr.A, ID.buildingA, e.A1, pr.B, ID.buildingB, e.B1],
  );
  const n = ROWS.notification!;
  await q(
    `INSERT INTO notification (id, building_id, access_request_id, user_id, channel, template) VALUES
    ($1,$2,$3,$4,'INBOX','approval_request'),($5,$2,$6,$7,'INBOX','approval_request'),($8,$9,$10,$11,'INBOX','approval_request')`,
    [
      n.A1,
      ID.buildingA,
      r.A1,
      ID.adminA1,
      n.A2,
      r.A2,
      ID.adminA2,
      n.B1,
      ID.buildingB,
      r.B1,
      ID.mgrB,
    ],
  );
  const b = ROWS.blocklist_entry!;
  await q(
    `INSERT INTO blocklist_entry (id, building_id, plate_norm, reason) VALUES ($1,$2,'MH01BL0001','test'),($3,$4,'MH01BL0002','test')`,
    [b.A, ID.buildingA, b.B, ID.buildingB],
  );
  const c = ROWS.csv_import!;
  await q(
    `INSERT INTO csv_import (id, building_id, company_id, expires_at) VALUES
    ($1,$2,$3,${NOW_PLUS(1)}),($4,$2,$5,${NOW_PLUS(1)}),($6,$7,$8,${NOW_PLUS(1)})`,
    [c.A1, ID.buildingA, ID.companyA1, c.A2, ID.companyA2, c.B1, ID.buildingB, ID.companyB1],
  );
  await q(
    `INSERT INTO audit_log (building_id, actor_kind, action, detail) VALUES
    ($1,'SYSTEM','test.a','{"label":"A"}'),($2,'SYSTEM','test.b','{"label":"B"}'),(NULL,'SYSTEM','test.none','{"label":"none"}')`,
    [ID.buildingA, ID.buildingB],
  );
}

/** Removes everything the world created. Audit rows are tagged "test.%" and need the trigger bypass. */
export async function wipeWorld(admin: pg.Pool): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    // Superuser only: the append-only trigger is disabled for this cleanup, then restored.
    await c.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_delete');
    await c.query(`DELETE FROM audit_log WHERE action LIKE 'test.%'`);
    await c.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_delete');
    await c.query('DELETE FROM sandbox');
    await c.query(`DELETE FROM "user" WHERE email LIKE '%@example.com'`);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
