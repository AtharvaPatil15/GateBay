import 'server-only';
import { AppError } from '@gatebay/shared';
import type { AuthContext, Role } from '../../server/auth/types';
import { services } from '../../server/container';
import { currentAuth } from '../../server/session';

const MAX_BODY = 200_000;

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function sameSite(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * The shared front of every JSON endpoint: a signed-in caller with the right role, a request from this site
 * (Origin must match the host), the per-session token for anything that changes data, a bounded JSON body,
 * and a typed error answer that never carries internals.
 */
export async function api(
  req: Request,
  opts: { roles: Role[]; write: boolean; binary?: number },
  fn: (auth: AuthContext, body: unknown) => Promise<unknown>,
): Promise<Response> {
  try {
    const auth = await currentAuth();
    if (!auth) return json({ error: { code: 'unauthenticated' } }, 401);
    if (!opts.roles.includes(auth.role)) return json({ error: { code: 'forbidden' } }, 403);
    let body: unknown = null;
    if (opts.write) {
      if (!sameSite(req)) return json({ error: { code: 'forbidden' } }, 403);
      services().auth.checkCsrf(auth, req.headers.get('x-csrf'));
      if (opts.binary) {
        // An image upload: the raw bytes, with a hard size limit checked before and after reading.
        if (!(req.headers.get('content-type') ?? '').startsWith('image/'))
          return json({ error: { code: 'invalid_image_type' } }, 415);
        if (Number(req.headers.get('content-length') ?? 0) > opts.binary)
          return json({ error: { code: 'image_too_large' } }, 413);
        // Read as a stream with a running count, so a request that hides its size (chunked) is cut off at the limit
        // instead of being held in memory first.
        const chunks: Uint8Array[] = [];
        let total = 0;
        const reader = req.body?.getReader();
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > opts.binary) {
              await reader.cancel();
              return json({ error: { code: 'image_too_large' } }, 413);
            }
            chunks.push(value);
          }
        return json(await fn(auth, Buffer.concat(chunks)));
      }
      if (!(req.headers.get('content-type') ?? '').startsWith('application/json'))
        return json({ error: { code: 'invalid' } }, 415);
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: { code: 'too_large' } }, 413);
      try {
        body = JSON.parse(text);
      } catch {
        return json({ error: { code: 'invalid' } }, 400);
      }
    }
    return json(await fn(auth, body));
  } catch (e) {
    if (e instanceof AppError) return json({ error: { code: e.code } }, e.status);
    console.error(
      'api error',
      e instanceof Error ? e.name + ' ' + e.message.slice(0, 300) : 'unknown',
    );
    return json({ error: { code: 'internal' } }, 500);
  }
}

export const GUARD_ROLES: Role[] = ['guard', 'building_manager'];
export const asObj = (b: unknown): Record<string, unknown> =>
  b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
