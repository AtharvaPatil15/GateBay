import { appendAudit } from './context-calls';
import type { Db, Tx } from './index';
import type { ImageStore } from './storage';

/**
 * Background jobs that run as the worker role (cross-tenant by design, doc 03 section 4). They go through the same
 * handle as the web app so there is still one place that builds a database client.
 */
const WORKER = { role: 'worker' } as const;
const BATCH = 500;

interface Stale {
  building_id: string;
  plate_norm: string;
}

/**
 * Closes entries that were never matched by an exit (PRD FR-14): a vehicle inside longer than the building's
 * `auto_close_hours` gets a system OUT event with result AUTO_CLOSED, and the counters go down. Locks are taken in
 * the same order as gate_commit (building counter, then company counter), so the job and a busy gate cannot deadlock.
 */
export async function autoCloseStale(db: Db, now: Date = new Date()): Promise<{ closed: number }> {
  const stale = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<Stale[]>`
      SELECT i.building_id, i.plate_norm
        FROM vehicle_inside i JOIN building b ON b.id = i.building_id
       WHERE i.since < ${now}::timestamptz - make_interval(hours => b.auto_close_hours)
       ORDER BY i.since LIMIT ${BATCH}`,
  );
  let closed = 0;
  for (const s of stale) {
    const done = await db.withContext(WORKER, (tx) => closeOne(tx, s, now));
    if (done) closed++;
  }
  return { closed };
}

async function closeOne(tx: Tx, s: Stale, now: Date): Promise<boolean> {
  const gate = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM gate WHERE building_id = ${s.building_id}::uuid ORDER BY created_at LIMIT 1`;
  if (!gate[0]) return false;
  await tx.$queryRaw`SELECT 1 FROM building_occupancy WHERE building_id = ${s.building_id}::uuid FOR UPDATE`;
  const gone = await tx.$queryRaw<
    { id: string; company_id: string | null; company_counted: boolean }[]
  >`
    DELETE FROM vehicle_inside i USING building b
     WHERE i.building_id = ${s.building_id}::uuid AND i.plate_norm = ${s.plate_norm}
       AND b.id = i.building_id AND i.since < ${now}::timestamptz - make_interval(hours => b.auto_close_hours)
    RETURNING i.gate_event_id AS id, i.company_id, i.company_counted`;
  const row = gone[0];
  if (!row) return false; // the vehicle left while the job was working
  await tx.$executeRaw`
    UPDATE building_occupancy SET inside_total = greatest(inside_total - 1, 0) WHERE building_id = ${s.building_id}::uuid`;
  if (row.company_counted && row.company_id) {
    await tx.$queryRaw`SELECT 1 FROM company_occupancy WHERE company_id = ${row.company_id}::uuid FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE company_occupancy SET inside_count = greatest(inside_count - 1, 0) WHERE company_id = ${row.company_id}::uuid`;
  }
  const ev = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, flagged,
                            occurred_at, company_id, company_counted)
    VALUES (gen_random_uuid(), ${s.building_id}::uuid, ${gate[0].id}::uuid, ${s.plate_norm}, 'OUT', 'AUTO_CLOSED',
            'AUTO_CLOSE', false, ${now}::timestamptz, ${row.company_id}::uuid, ${row.company_counted})
    RETURNING id`;
  await appendAudit(tx, {
    actorKind: 'SYSTEM',
    buildingId: s.building_id,
    action: 'gate.auto_close',
    subjectType: 'gate_event',
    subjectId: ev[0]!.id,
    detail: { plate: s.plate_norm },
  });
  return true;
}

/**
 * Nightly: the counters are the fast path, `vehicle_inside` is the truth. Missing building counters are created,
 * any counter that disagrees is corrected, and every correction is written to the audit log so drift is visible.
 */
export async function recomputeOccupancy(
  db: Db,
  now: Date = new Date(),
): Promise<{ buildings: number; corrected: number }> {
  await db.withContext(WORKER, (tx) => tx.$queryRaw`SELECT ensure_building_occupancy()`);
  const buildings = await db.withContext(
    WORKER,
    (tx) => tx.$queryRaw<{ id: string }[]>`SELECT id FROM building`,
  );
  let corrected = 0;
  for (const b of buildings) {
    corrected += await db.withContext(WORKER, (tx) => recomputeBuilding(tx, b.id, now));
  }
  return { buildings: buildings.length, corrected };
}

async function recomputeBuilding(tx: Tx, buildingId: string, now: Date): Promise<number> {
  const locked = await tx.$queryRaw<{ inside_total: number }[]>`
    SELECT inside_total FROM building_occupancy WHERE building_id = ${buildingId}::uuid FOR UPDATE`;
  const actual = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM vehicle_inside WHERE building_id = ${buildingId}::uuid`;
  const drift: { scope: string; id: string; was: number; now: number }[] = [];
  if (locked[0] && locked[0].inside_total !== actual[0]!.n)
    drift.push({
      scope: 'building',
      id: buildingId,
      was: locked[0].inside_total,
      now: actual[0]!.n,
    });
  await tx.$executeRaw`
    UPDATE building_occupancy SET inside_total = ${actual[0]!.n}, recomputed_at = ${now}::timestamptz
     WHERE building_id = ${buildingId}::uuid`;

  const companies = await tx.$queryRaw<
    { company_id: string; inside_count: number; actual: number }[]
  >`
    SELECT co.company_id, co.inside_count, coalesce(x.n, 0)::int AS actual
      FROM company_occupancy co
      LEFT JOIN (SELECT company_id, count(*)::int AS n FROM vehicle_inside
                  WHERE building_id = ${buildingId}::uuid AND company_counted GROUP BY company_id) x
        ON x.company_id = co.company_id
     WHERE co.building_id = ${buildingId}::uuid
       FOR UPDATE OF co`;
  for (const c of companies) {
    if (c.inside_count !== c.actual)
      drift.push({ scope: 'company', id: c.company_id, was: c.inside_count, now: c.actual });
    await tx.$executeRaw`
      UPDATE company_occupancy SET inside_count = ${c.actual}, recomputed_at = ${now}::timestamptz
       WHERE company_id = ${c.company_id}::uuid`;
  }
  if (drift.length > 0)
    await appendAudit(tx, {
      actorKind: 'SYSTEM',
      buildingId,
      action: 'occupancy.drift_corrected',
      subjectType: 'building',
      subjectId: buildingId,
      detail: { drift },
    });
  return drift.length;
}

/**
 * Retention for plate photos (doc 03 section 7): when `delete_after` has passed, the stored object is deleted first
 * and only then is `image_key` cleared, so a crash in between leaves a key that points at nothing, never an object
 * that nothing points at. The row stays (text read and confirmed, no image).
 */
export async function retentionImages(
  db: Db,
  store: ImageStore,
  now: Date = new Date(),
): Promise<{ deleted: number; missing: number; failed: number }> {
  let deleted = 0;
  let missing = 0;
  const skip: string[] = []; // rows that failed this run, so one bad row cannot block the rest of the queue
  for (let round = 0; round < 20; round++) {
    const due = await db.withContext(
      WORKER,
      (tx) =>
        tx.$queryRaw<{ id: string; building_id: string; image_key: string }[]>`
        SELECT id, building_id, image_key FROM plate_read
         WHERE image_key IS NOT NULL AND delete_after < ${now}::timestamptz
           AND id <> ALL(${skip}::uuid[])
         ORDER BY delete_after, id LIMIT ${BATCH}`,
    );
    if (due.length === 0) break;
    const cleared: Record<string, number> = {};
    for (const r of due) {
      try {
        if (await store.delete(r.image_key)) deleted++;
        else missing++; // nothing on disk under that key: say so, then clear it
        await db.withContext(
          WORKER,
          (tx) =>
            tx.$executeRaw`UPDATE plate_read SET image_key = NULL, updated_at = now() WHERE id = ${r.id}::uuid AND image_key = ${r.image_key}`,
        );
        cleared[r.building_id] = (cleared[r.building_id] ?? 0) + 1;
      } catch {
        skip.push(r.id);
      }
    }
    // One row per building and batch (FR-32): a row per photo would bury everything else in the log.
    for (const [buildingId, count] of Object.entries(cleared))
      await db.withContext(WORKER, (tx) =>
        appendAudit(tx, {
          actorKind: 'SYSTEM',
          buildingId,
          action: 'retention.photos',
          subjectType: 'building',
          subjectId: buildingId,
          detail: { count },
        }),
      );
  }
  return { deleted, missing, failed: skip.length };
}
