import { autoCloseStale, createDb, recomputeOccupancy } from '@gatebay/db';

/**
 * The background worker (ADR-003: one process, a simple loop). Stage 2 jobs: close entries that never got an exit,
 * and recompute the occupancy counters each night. It connects as the worker role and nothing else.
 */
const url = process.env.DATABASE_URL_WORKER;
if (!url) {
  console.error('worker: DATABASE_URL_WORKER is not set');
  process.exit(1);
}
const db = createDb(url, { poolMax: 3 });

const AUTO_CLOSE_EVERY_MS = 10 * 60_000;
const RECOMPUTE_EVERY_MS = 24 * 3600_000;

async function guarded(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    const out = await fn();
    console.info(`worker: ${name}`, JSON.stringify(out));
  } catch (e) {
    // The message only; a connection string or row value must not reach the log.
    console.error(`worker: ${name} failed`, e instanceof Error ? e.name : 'error');
  }
}

await guarded('recompute', () => recomputeOccupancy(db));
await guarded('auto-close', () => autoCloseStale(db));
const timers = [
  setInterval(() => void guarded('auto-close', () => autoCloseStale(db)), AUTO_CLOSE_EVERY_MS),
  setInterval(() => void guarded('recompute', () => recomputeOccupancy(db)), RECOMPUTE_EVERY_MS),
];

const stop = async () => {
  for (const t of timers) clearInterval(t);
  await db.disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
