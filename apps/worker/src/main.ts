import {
  autoCloseStale,
  clearClosedMessages,
  createDb,
  dispatchDue,
  escalateAndExpire,
  expireSandboxes,
  EncryptedFileStore,
  recomputeOccupancy,
  retentionApprovalTokens,
  retentionAudit,
  retentionEvents,
  retentionImages,
  retentionImports,
  retentionNotifications,
  retentionRequests,
  retentionSignIn,
  retentionSyncIssues,
  retentionVehicles,
  retentionVisitors,
  sweepLimits,
} from '@gatebay/db';
import { previousSecrets } from '@gatebay/shared';
import { createJobs } from './jobs';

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
const images = new EncryptedFileStore(
  process.env.IMAGE_DIR ?? '.local/images',
  secret,
  previousSecrets(process.env.APP_SECRET_PREVIOUS),
);
const auditUrl = process.env.DATABASE_URL_AUDIT_RETENTION;
const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
const TIMEOUTS_EVERY_MS = 15_000;
const DISPATCH_EVERY_MS = 10_000;
const AUTO_CLOSE_EVERY_MS = 10 * 60_000;
const IMAGES_EVERY_MS = 3600_000;
const SANDBOX_EVERY_MS = 10 * 60_000;
const RECOMPUTE_EVERY_MS = 24 * 3600_000;
const IMPORTS_EVERY_MS = 10 * 60_000;
const LIMITS_EVERY_MS = 10 * 60_000;
const RETENTION_EVERY_MS = 24 * 3600_000;

/** How long a stop waits for running jobs. A container needs a longer grace period than this. */
const STOP_WAIT_MS = 10_000;

const jobs = createJobs(console);
const timers: NodeJS.Timeout[] = [];
const every = (ms: number, fn: () => unknown) => timers.push(setInterval(() => void fn(), ms));

// Set before the first job, so a stop during start-up waits for it too.
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  for (const t of timers) clearInterval(t);
  const unfinished = await jobs.stop(STOP_WAIT_MS);
  if (unfinished.length > 0) console.error(`worker: stopped during ${unfinished.join(', ')}`);
  await db.disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await db.worker.beat();
// The number of buildings looked at is not news; a corrected counter is.
const recompute = async () => {
  const { corrected } = await recomputeOccupancy(db);
  return { corrected };
};
await jobs.run('recompute', recompute);
await jobs.run('auto-close', () => autoCloseStale(db));
await jobs.run('photos', () => retentionImages(db, images));
// One map for the life of the process, so a sandbox that fails to delete is skipped for a while and the rest go on.
const expiryBackoff = new Map<string, number>();
if (!auditUrl)
  console.warn(
    'worker: DATABASE_URL_AUDIT_RETENTION is not set: sandboxes and old audit rows stay',
  );
const sandboxes = async () =>
  auditUrl ? expireSandboxes(db, images, auditUrl, new Date(), expiryBackoff) : null;
await jobs.run('sandboxes', sandboxes);
const imports = () => jobs.run('retention-imports', () => retentionImports(db));
const limits = () => jobs.run('limits', () => sweepLimits(db));
// Each one on its own, so a rule that fails does not stop the others.
const nightly = async () => {
  await jobs.run('retention-events', () => retentionEvents(db));
  await jobs.run('retention-visitors', () => retentionVisitors(db));
  await jobs.run('retention-notifications', () => retentionNotifications(db));
  await jobs.run('retention-vehicles', () => retentionVehicles(db));
  await jobs.run('retention-sign-in', () => retentionSignIn(db));
  await jobs.run('retention-approval-links', () => retentionApprovalTokens(db));
  // After the events, which keep the request they point at.
  await jobs.run('retention-requests', () => retentionRequests(db));
  await jobs.run('retention-sync-issues', () => retentionSyncIssues(db));
  await jobs.run('retention-audit', async () => (auditUrl ? retentionAudit(db, auditUrl) : null));
};
await imports();
await limits();
await nightly();
if (!stopping) {
  every(30_000, () => db.worker.beat().catch(() => undefined));
  every(TIMEOUTS_EVERY_MS, () => jobs.run('timeouts', () => escalateAndExpire(db, appUrl)));
  every(DISPATCH_EVERY_MS, async () => {
    await jobs.run('messages', () => dispatchDue(db));
    await jobs.run('unsent-texts', () => clearClosedMessages(db));
  });
  every(AUTO_CLOSE_EVERY_MS, () => jobs.run('auto-close', () => autoCloseStale(db)));
  every(IMAGES_EVERY_MS, () => jobs.run('photos', () => retentionImages(db, images)));
  every(SANDBOX_EVERY_MS, () => jobs.run('sandboxes', sandboxes));
  every(RECOMPUTE_EVERY_MS, () => jobs.run('recompute', recompute));
  every(IMPORTS_EVERY_MS, imports);
  every(LIMITS_EVERY_MS, limits);
  every(RETENTION_EVERY_MS, nightly);
  console.info('worker: ready');
}
