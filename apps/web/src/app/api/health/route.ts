import { services } from '../../../server/container';

export const dynamic = 'force-dynamic';

const WORKER_STALE_MS = 3 * 60_000;

/**
 * Public status: is the app up, can it reach the database, is the worker beating, and is the optional reader
 * answering. Reveals nothing but those four words and the sandbox count, which is not secret in a public demo.
 */
let cached: { at: number; body: Record<string, unknown>; status: number } | null = null;

export async function GET(): Promise<Response> {
  // The page is public, so answer from a five second memory: a flood of checks costs one query and one probe.
  if (cached && Date.now() - cached.at < 5000)
    return Response.json(cached.body, {
      status: cached.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  const { db, config, demo } = services();
  const out: Record<string, unknown> = { app: 'ok' };
  let status = 200;
  try {
    out.database = 'ok';
    const beat = await db.worker.lastBeat();
    out.worker = beat && Date.now() - beat.getTime() < WORKER_STALE_MS ? 'ok' : 'stale';
    if (demo.enabled) out.sandboxes = await db.demo.count();
  } catch {
    out.database = 'down';
    status = 503;
  }
  out.reader = await fetch(`${config.READER_URL}/health`, {
    signal: AbortSignal.timeout(1000),
  }).then(
    (r) => (r.ok ? 'ok' : 'down'),
    () => 'down',
  );
  cached = { at: Date.now(), body: out, status };
  return Response.json(out, { status, headers: { 'Cache-Control': 'no-store' } });
}
