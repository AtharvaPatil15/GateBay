import {
  autoCloseStale,
  createDb,
  dispatchDue,
  escalateAndExpire,
  expireSandboxes,
  EncryptedFileStore,
  recomputeOccupancy,
  retentionAudit,
  retentionEvents,
  retentionImages,
  retentionImports,
  retentionNotifications,
  retentionVehicles,
  retentionVisitors,
} from '@gatebay/db';

/**
 * The background worker (ADR-003: one process, a simple loop): timeouts, messages, auto-close, occupancy recompute,
 * sandbox expiry and the retention jobs of doc 03 section 7. It connects as the worker role, except that audit rows
 * are deleted over the audit_retention connection.
 */
const url = process.env.DATABASE_URL_WORKER;
if (!url) {
  console.error('worker: DATABASE_URL_WORKER is not set');
  process.exit(1);
}
const db = createDb(url, { poolMax: 3 });

const secret = process.env.APP_SECRET;
if (!secret || secret.length < 32) {
  console.error('worker: APP_SECRET is not set (needed to open stored photos)');
  process.exit(1);
}
const images = new EncryptedFileStore(process.env.IMAGE_DIR ?? '.local/images', secret);
const auditUrl = process.env.DATABASE_URL_AUDIT_RETENTION;
const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
const TIMEOUTS_EVERY_MS = 15_000;
const DISPATCH_EVERY_MS = 10_000;
const AUTO_CLOSE_EVERY_MS = 10 * 60_000;
const IMAGES_EVERY_MS = 3600_000;
const SANDBOX_EVERY_MS = 10 * 60_000;
const RECOMPUTE_EVERY_MS = 24 * 3600_000;
const IMPORTS_EVERY_MS = 10 * 60_000;
const RETENTION_EVERY_MS = 24 * 3600_000;

async function guarded(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    const out = await fn();
    console.info(`worker: ${name}`, JSON.stringify(out));
  } catch (e) {
    // The message only; a connection string or row value must not reach the log.
    console.error(`worker: ${name} failed`, e instanceof Error ? e.name : 'error');
  }
}

await db.worker.beat();
await guarded('recompute', () => recomputeOccupancy(db));
await guarded('auto-close', () => autoCloseStale(db));
await guarded('photos', () => retentionImages(db, images));
// One map for the life of the process, so a sandbox that fails to delete is skipped for a while and the rest go on.
const expiryBackoff = new Map<string, number>();
const sandboxes = () =>
  auditUrl
    ? expireSandboxes(db, images, auditUrl, new Date(), expiryBackoff)
    : Promise.resolve('skipped: DATABASE_URL_AUDIT_RETENTION is not set');
await guarded('sandboxes', sandboxes);
const imports = () => guarded('retention-imports', () => retentionImports(db));
// Each one on its own, so a rule that fails does not stop the others.
const nightly = async () => {
  await guarded('retention-events', () => retentionEvents(db));
  await guarded('retention-visitors', () => retentionVisitors(db));
  await guarded('retention-notifications', () => retentionNotifications(db));
  await guarded('retention-vehicles', () => retentionVehicles(db));
  await guarded('retention-audit', () =>
    auditUrl
      ? retentionAudit(db, auditUrl)
      : Promise.resolve('skipped: DATABASE_URL_AUDIT_RETENTION is not set'),
  );
};
await imports();
await nightly();
const timers = [
  setInterval(() => void db.worker.beat().catch(() => undefined), 30_000),
  setInterval(
    () => void guarded('timeouts', () => escalateAndExpire(db, appUrl)),
    TIMEOUTS_EVERY_MS,
  ),
  setInterval(() => void guarded('messages', () => dispatchDue(db)), DISPATCH_EVERY_MS),
  setInterval(() => void guarded('auto-close', () => autoCloseStale(db)), AUTO_CLOSE_EVERY_MS),
  setInterval(() => void guarded('photos', () => retentionImages(db, images)), IMAGES_EVERY_MS),
  setInterval(() => void guarded('sandboxes', sandboxes), SANDBOX_EVERY_MS),
  setInterval(() => void guarded('recompute', () => recomputeOccupancy(db)), RECOMPUTE_EVERY_MS),
  setInterval(() => void imports(), IMPORTS_EVERY_MS),
  setInterval(() => void nightly(), RETENTION_EVERY_MS),
];

const stop = async () => {
  for (const t of timers) clearInterval(t);
  await db.disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
