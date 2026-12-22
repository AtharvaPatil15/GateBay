import pg from 'pg';
import type { PrismaClient } from '../../../db/generated/client';
import type { Db } from './index';
import type { ImageStore } from './storage';

/** The demo calls that run before or beside a tenant context. Definer functions only (migration 20270102000000). */
export interface DemoTarget {
  userId: string;
  email: string;
  buildingId: string;
  companyId: string | null;
  deviceId: string | null;
  role: string;
}
export interface OutboxRow {
  id: string;
  createdAt: Date;
  channel: string;
  recipient: string | null;
  template: string;
  body: string | null;
  status: string;
}
export interface DemoCaps {
  globalCap: number;
  reserve: number;
  perBucket: number;
  perBucketHour: number;
  idleHours: number;
  totalHours: number;
}
export interface DemoApi {
  createSandbox(
    bucket: string,
    world: unknown,
    invited: boolean,
    caps: DemoCaps,
  ): Promise<{ outcome: 'ok' | 'global_cap' | 'bucket_cap'; sandboxId: string | null }>;
  /** True while the owner has paused new sandboxes (`npm run demo:pause -- on`). */
  isPaused(): Promise<boolean>;
  /** Counts one use of an owner invitation (by hash). False once it has been used `max` times. */
  useInvite(hash: string, max: number): Promise<boolean>;
  /** Is this session a sandbox session? Also keeps the sandbox alive. */
  /** 'none' for an ordinary session, 'live' for a sandbox in use, 'expired' for one past its limits and not yet deleted. */
  sessionKind(sessionId: string): Promise<'none' | 'live' | 'expired'>;
  /** The person holding `role` in the caller's own sandbox, or null. The sandbox is read from the session. */
  target(sessionId: string, role: string): Promise<DemoTarget | null>;
  outbox(sessionId: string, limit: number): Promise<OutboxRow[]>;
  /** Live sandboxes, for the health page. */
  count(): Promise<number>;
  /** The sandbox tablet of a building just created (used once, to start the first guard session). */
  deviceOf(buildingId: string): Promise<string | null>;
}

export function demoApi(db: PrismaClient): DemoApi {
  return {
    async createSandbox(bucket, world, invited, caps) {
      const rows = await db.$queryRaw<{ outcome: string; out_sandbox: string | null }[]>`
        SELECT * FROM demo_create_sandbox(${bucket}, ${JSON.stringify(world)}::jsonb, ${invited},
          ${caps.globalCap}::int, ${caps.reserve}::int, ${caps.perBucket}::int, ${caps.perBucketHour}::int,
          ${caps.idleHours}::int, ${caps.totalHours}::int)`;
      const r = rows[0];
      return { outcome: (r?.outcome ?? 'global_cap') as 'ok', sandboxId: r?.out_sandbox ?? null };
    },
    async isPaused() {
      const rows = await db.$queryRaw<{ p: boolean }[]>`SELECT demo_is_paused() AS p`;
      return rows[0]?.p === true;
    },
    async useInvite(hash, max) {
      const rows = await db.$queryRaw<
        { ok: boolean }[]
      >`SELECT demo_use_invite(${hash}, ${max}::int) AS ok`;
      return rows[0]?.ok === true;
    },
    async sessionKind(sessionId) {
      const rows = await db.$queryRaw<
        { role: string }[]
      >`SELECT role FROM demo_target(${sessionId}::uuid, NULL)`;
      const r = rows[0]?.role;
      return r === 'sandbox' ? 'live' : r === 'expired' ? 'expired' : 'none';
    },
    async target(sessionId, role) {
      const rows = await db.$queryRaw<
        {
          user_id: string;
          email: string;
          building_id: string;
          company_id: string | null;
          device_id: string | null;
          role: string;
        }[]
      >`SELECT * FROM demo_target(${sessionId}::uuid, ${role})`;
      const r = rows[0];
      return r
        ? {
            userId: r.user_id,
            email: r.email,
            buildingId: r.building_id,
            companyId: r.company_id,
            deviceId: r.device_id,
            role: r.role,
          }
        : null;
    },
    async count() {
      const r = await db.$queryRaw<{ n: number }[]>`SELECT demo_live_count() AS n`;
      return r[0]?.n ?? 0;
    },
    async deviceOf(buildingId) {
      const rows = await db.$queryRaw<
        { demo_device_of: string | null }[]
      >`SELECT demo_device_of(${buildingId}::uuid)`;
      return rows[0]?.demo_device_of ?? null;
    },
    async outbox(sessionId, limit) {
      const rows = await db.$queryRaw<
        {
          id: string;
          created_at: Date;
          channel: string;
          recipient_address: string | null;
          template: string;
          body_rendered: string | null;
          status: string;
        }[]
      >`SELECT * FROM demo_outbox(${sessionId}::uuid, ${limit}::int)`;
      return rows.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        channel: r.channel,
        recipient: r.recipient_address,
        template: r.template,
        body: r.body_rendered,
        status: r.status,
      }));
    },
  };
}

const WORKER = { role: 'worker' } as const;

/**
 * Deletes sandboxes past their idle or total life. Order matters (doc 06 section 5): the stored photos go first,
 * then the rows. If a photo cannot be deleted the sandbox is left alone and tried again next time, so a failure can
 * leave a sandbox too long but never a file without its row. The audit rows of the deleted building are removed over
 * the audit retention connection, the only role allowed to delete from the log.
 */
export async function expireSandboxes(
  db: Db,
  images: ImageStore,
  auditUrl: string,
  now: Date = new Date(),
  /** Sandboxes that failed earlier in this process: tried again only after a pause, so one bad one cannot starve the rest. */
  backoff: Map<string, number> = new Map(),
): Promise<{ deleted: number; photos: number; auditRows: number; failed: number }> {
  const skip = [...backoff.entries()]
    .filter(([, until]) => until > now.getTime())
    .map(([id]) => id);
  const due = await db.withContext(
    WORKER,
    (tx) =>
      tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM sandbox
       WHERE (expires_at < ${now}::timestamptz OR hard_expires_at < ${now}::timestamptz)
         AND id <> ALL(${skip}::uuid[])
       ORDER BY expires_at LIMIT 50`,
  );
  const out = { deleted: 0, photos: 0, auditRows: 0, failed: 0 };
  const audit = new pg.Pool({ connectionString: auditUrl, max: 1 });
  try {
    for (const s of due) {
      try {
        const done = await expireOne(db, images, audit, s.id, now);
        if (!done) continue; // used again since it was listed: leave it
        out.deleted++;
        out.photos += done.photos;
        out.auditRows += done.auditRows;
      } catch {
        out.failed++;
        backoff.set(s.id, now.getTime() + 10 * 60_000);
      }
    }
  } finally {
    await audit.end();
  }
  return out;
}

async function expireOne(
  db: Db,
  images: ImageStore,
  audit: pg.Pool,
  id: string,
  now: Date,
): Promise<{ photos: number; auditRows: number } | null> {
  const info = await db.withContext(WORKER, async (tx) => {
    const buildings = await tx.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE o.sandbox_id = ${id}::uuid`;
    const ids = buildings.map((b) => b.id);
    const keys = ids.length
      ? await tx.$queryRaw<{ image_key: string }[]>`
          SELECT image_key FROM plate_read WHERE building_id = ANY(${ids}::uuid[]) AND image_key IS NOT NULL`
      : [];
    return { ids, keys: keys.map((k) => k.image_key) };
  });
  // Storage first. If any object cannot be deleted this throws and the sandbox stays, to be tried again.
  for (const key of info.keys) await images.delete(key);
  const gone = await db
    .withContext(WORKER, async (tx) => {
      // One conditional delete: only if it is still past its limit, and no photo was stored since the keys were listed.
      const now2 = await tx.$queryRaw<{ image_key: string }[]>`
      SELECT image_key FROM plate_read
       WHERE building_id = ANY(${info.ids}::uuid[]) AND image_key IS NOT NULL`;
      const listed = new Set(info.keys);
      if (now2.some((k) => !listed.has(k.image_key))) return false; // a photo arrived after the list was made
      // The marker lets the audit retention role clean up this building's log at once (see the migration).
      for (const b of info.ids)
        await tx.$executeRaw`
        INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id)
        VALUES (${b}::uuid, 'SYSTEM', 'demo.sandbox_deleted', 'sandbox', ${id}::uuid)`;
      const n = await tx.$executeRaw`
      DELETE FROM sandbox WHERE id = ${id}::uuid
         AND (expires_at < ${now}::timestamptz OR hard_expires_at < ${now}::timestamptz)`;
      if (n === 0) throw new Error('sandbox_in_use'); // rolls the marker back
      return true;
    })
    .catch((e: unknown) => {
      if (e instanceof Error && e.message === 'sandbox_in_use') return false;
      throw e;
    });
  if (!gone) return null;
  let auditRows = 0;
  if (info.ids.length) {
    // If this fails the rows stay behind with their marker; the one-day rule for a gone building removes them later.
    const r = await audit
      .query('DELETE FROM audit_log WHERE building_id = ANY($1::uuid[])', [info.ids])
      .catch(() => null);
    auditRows = r?.rowCount ?? 0;
  }
  return { photos: info.keys.length, auditRows };
}
