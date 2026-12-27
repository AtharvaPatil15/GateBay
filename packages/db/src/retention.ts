import pg from 'pg';
import type { Db } from './index';

/**
 * Retention jobs (doc 03 section 7, AC-RET-1). Plate photos are in worker-jobs.ts and sandboxes in demo.ts.
 *
 * Every job runs as the worker role except the audit log, which only `audit_retention` may delete from. Each deletion
 * and its audit row (FR-32: a count per building, no personal data) are one statement, so neither happens alone.
 * Running a job twice changes nothing the second time.
 */

/**
 * The fixed periods, in one place. Gate events, requests and sync issues are not here: their period is the building's
 * own `event_retention_months` (column default 12).
 */
export const RETENTION = {
  visitorContactDays: 90,
  messageBodyDays: 30,
  inactiveVehicleDays: 90,
  importStagingHours: 1,
  /** One-time codes, after they end. They live for minutes. */
  codeDays: 1,
  /** Sessions, invitation and reset links, and approval links, after they end or were used. */
  signInDays: 30,
  /** The database policy on audit_log enforces 24 months as well, so a smaller value here deletes nothing early. */
  auditMonths: 24,
} as const;

const WORKER = { role: 'worker' } as const;
const DAY = 24 * 3600_000;
const HOUR = 3600_000;

/** What replaces a contact address. Not NULL: a message must keep either a user or an address (check constraint). */
const REMOVED = '[removed]';
/** The in-app inbox shows the body, so it gets a notice where the other channels get nothing. */
const INBOX_REMOVED = `Message removed\n\nThe text of this message was deleted after ${RETENTION.messageBodyDays} days.`;

const total = (rows: { n: number }[]) => rows.reduce((sum, r) => sum + r.n, 0);

/**
 * Gate events past the building's retention period. An entry whose vehicle is still inside is kept: deleting it would
 * cascade into `vehicle_inside` and leave the counters wrong. The counters never read the event log, so nothing else
 * moves. Plate reads hold the plate text, so those left without an event and without a stored photo go too; one that
 * still has a photo waits for the photo job, which deletes the file before it forgets the key.
 */
export async function retentionEvents(
  db: Db,
  now: Date = new Date(),
): Promise<{ events: number; reads: number }> {
  return db.withContext(WORKER, async (tx) => {
    const rows = await tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM gate_event e USING building b
         WHERE b.id = e.building_id
           AND e.occurred_at < ${now}::timestamptz - make_interval(months => b.event_retention_months)
           AND NOT EXISTS (SELECT 1 FROM vehicle_inside i
                            WHERE i.gate_event_id = e.id AND i.building_id = e.building_id)
        RETURNING e.building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.events', 'building', building_id, jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`;
    const reads = await tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM plate_read r USING building b
         WHERE b.id = r.building_id AND r.gate_event_id IS NULL AND r.image_key IS NULL
           AND r.created_at < ${now}::timestamptz - make_interval(months => b.event_retention_months)
        RETURNING r.building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.plate_reads', 'building', building_id,
             jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`;
    return { events: total(rows), reads: total(reads) };
  });
}

/**
 * Visitor phone and email, 90 days after the pass ends, on the pass and on the messages that were addressed to them.
 * The pass itself stays (the gate log points at it), with the visitor's name, which is not a contact detail.
 */
export async function retentionVisitors(
  db: Db,
  now: Date = new Date(),
): Promise<{ passes: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.visitorContactDays * DAY);
  return db.withContext(WORKER, async (tx) => {
    await tx.$executeRaw`
      UPDATE notification n SET recipient_address = ${REMOVED}
        FROM visitor_pass p
       WHERE p.id = n.visitor_pass_id AND p.building_id = n.building_id
         AND p.valid_to < ${cutoff}::timestamptz AND n.recipient_address <> ${REMOVED}`;
    const rows = await tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        UPDATE visitor_pass SET visitor_phone = NULL, visitor_email = NULL
         WHERE valid_to < ${cutoff}::timestamptz AND (visitor_phone IS NOT NULL OR visitor_email IS NOT NULL)
        RETURNING building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.visitors', 'building', building_id, jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`;
    return { passes: total(rows) };
  });
}

/**
 * Message text, 30 days after the message was written. The row stays (who, when, which channel, what happened). The
 * text can contain an approval link and a plate, so it goes for every status.
 */
export async function retentionNotifications(
  db: Db,
  now: Date = new Date(),
): Promise<{ blanked: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.messageBodyDays * DAY);
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        UPDATE notification
           SET body_rendered = CASE WHEN channel = 'INBOX' THEN ${INBOX_REMOVED} ELSE NULL END
         WHERE created_at < ${cutoff}::timestamptz
           AND body_rendered IS NOT NULL AND body_rendered <> ${INBOX_REMOVED}
        RETURNING building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.notifications', 'building', building_id,
             jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { blanked: total(rows) };
}

/**
 * Vehicles switched off more than 90 days ago. A missing `deactivated_at` on an inactive vehicle means it was switched
 * off before the column existed and counts as old (known issue 11). Gate events keep their plate; only their link to
 * the registry entry is emptied by the foreign key.
 */
export async function retentionVehicles(
  db: Db,
  now: Date = new Date(),
): Promise<{ vehicles: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.inactiveVehicleDays * DAY);
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM vehicle
         WHERE NOT active AND (deactivated_at IS NULL OR deactivated_at < ${cutoff}::timestamptz)
        RETURNING building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.vehicles', 'building', building_id, jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { vehicles: total(rows) };
}

/** CSV dry runs hold the uploaded rows, owner names included. They go after an hour, whether committed or not. */
export async function retentionImports(
  db: Db,
  now: Date = new Date(),
): Promise<{ imports: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.importStagingHours * HOUR);
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM csv_import WHERE created_at < ${cutoff}::timestamptz RETURNING building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.imports', 'building', building_id, jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { imports: total(rows) };
}

/**
 * Sessions, one-time codes, and invitation and reset links, once they are over. They belong to a person and not to a
 * building, so the run is recorded in one row without a building.
 */
export async function retentionSignIn(
  db: Db,
  now: Date = new Date(),
): Promise<{ sessions: number; codes: number; links: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.signInDays * DAY);
  const codeCutoff = new Date(now.getTime() - RETENTION.codeDays * DAY);
  return db.withContext(WORKER, async (tx) => {
    // least() ignores an empty revoked_at or used_at
    const sessions = await tx.$executeRaw`
      DELETE FROM session WHERE least(expires_at, revoked_at) < ${cutoff}::timestamptz`;
    const codes = await tx.$executeRaw`
      DELETE FROM otp_challenge WHERE least(expires_at, used_at) < ${codeCutoff}::timestamptz`;
    const links = await tx.$executeRaw`
      DELETE FROM auth_token WHERE least(expires_at, used_at) < ${cutoff}::timestamptz`;
    if (sessions + codes + links > 0)
      await tx.$executeRaw`
        INSERT INTO audit_log (actor_kind, action, subject_type, detail)
        VALUES ('SYSTEM', 'retention.sign_in', 'session',
                jsonb_build_object('sessions', ${sessions}::int, 'codes', ${codes}::int, 'links', ${links}::int))`;
    return { sessions, codes, links };
  });
}

/** Approval links that were used or have ended. The request keeps who answered it, when and how. */
export async function retentionApprovalTokens(
  db: Db,
  now: Date = new Date(),
): Promise<{ approvalLinks: number }> {
  const cutoff = new Date(now.getTime() - RETENTION.signInDays * DAY);
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM approval_token WHERE least(expires_at, used_at) < ${cutoff}::timestamptz RETURNING building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.approval_links', 'building', building_id,
             jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { approvalLinks: total(rows) };
}

/**
 * Requests past the building's retention period, with their messages. An open one stays, and so does one that a kept
 * gate event points at: the log would lose the reason the car was let in. It goes once the event has gone.
 */
export async function retentionRequests(
  db: Db,
  now: Date = new Date(),
): Promise<{ requests: number }> {
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM access_request r USING building b
         WHERE b.id = r.building_id AND r.status NOT IN ('PENDING', 'ESCALATED')
           AND r.created_at < ${now}::timestamptz - make_interval(months => b.event_retention_months)
           AND NOT EXISTS (SELECT 1 FROM gate_event e
                            WHERE e.access_request_id = r.id AND e.building_id = r.building_id)
        RETURNING r.building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.requests', 'building', building_id, jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { requests: total(rows) };
}

/** Sync issues a manager has resolved, past the same period. An open one stays until somebody has looked at it. */
export async function retentionSyncIssues(
  db: Db,
  now: Date = new Date(),
): Promise<{ syncIssues: number }> {
  const rows = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      WITH gone AS (
        DELETE FROM gate_sync_issue s USING building b
         WHERE b.id = s.building_id
           AND s.resolved_at < ${now}::timestamptz - make_interval(months => b.event_retention_months)
        RETURNING s.building_id)
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      SELECT building_id, 'SYSTEM', 'retention.sync_issues', 'building', building_id,
             jsonb_build_object('count', count(*))
        FROM gone GROUP BY building_id
      RETURNING (detail->>'count')::int AS n`,
  );
  return { syncIssues: total(rows) };
}

/**
 * Audit rows past 24 months, and rows of a building that no longer exists for more than a day (the sandbox rows that
 * `expireSandboxes` could not remove at once). It connects as `audit_retention`, the only role with DELETE on the log;
 * that role cannot insert, so the record of the run is written by the worker.
 */
export async function retentionAudit(
  db: Db,
  auditUrl: string,
  now: Date = new Date(),
): Promise<{ auditRows: number }> {
  const audit = new pg.Pool({ connectionString: auditUrl, max: 1 });
  let auditRows: number;
  try {
    const r = await audit.query(
      `DELETE FROM audit_log a
        WHERE a.at < $1::timestamptz - make_interval(months => $2::int)
           OR (a.building_id IS NOT NULL AND a.at < $1::timestamptz - interval '1 day'
               AND NOT EXISTS (SELECT 1 FROM building b WHERE b.id = a.building_id))`,
      [now, RETENTION.auditMonths],
    );
    auditRows = r.rowCount ?? 0;
  } finally {
    await audit.end();
  }
  if (auditRows > 0)
    await db.withContext(
      WORKER,
      (tx) => tx.$executeRaw`
        INSERT INTO audit_log (actor_kind, action, subject_type, detail)
        VALUES ('SYSTEM', 'retention.audit', 'audit_log', jsonb_build_object('count', ${auditRows}::int))`,
    );
  return { auditRows };
}
