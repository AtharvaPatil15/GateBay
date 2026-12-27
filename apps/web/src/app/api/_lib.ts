import 'server-only';
import { AppError, forbidden, invalid } from '@gatebay/shared';
import type { RevokedPhone } from '../../server/auth/service';
import type { AuthContext, Role } from '../../server/auth/types';
import { readBody } from '../../server/body';
import { services } from '../../server/container';
import { openProof } from '../../server/proof';
import { currentAuth, revokedPhone } from '../../server/session';

const MAX_BODY = 200_000; // bytes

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

async function answer(work: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await work());
  } catch (e) {
    if (e instanceof AppError) return json({ error: { code: e.code } }, e.status);
    console.error(
      'api error',
      e instanceof Error ? e.name + ' ' + e.message.slice(0, 300) : 'unknown',
    );
    return json({ error: { code: 'internal' } }, 500);
  }
}

/** Everything a request must carry besides the cookie, then its body. */
async function receive(
  req: Request,
  who: Pick<AuthContext, 'csrf' | 'proofKey'>,
  opts: { write: boolean; signed: boolean; binary?: number },
): Promise<unknown> {
  if (opts.write) {
    if (!sameSite(req)) throw forbidden();
    services().auth.checkCsrf(who, req.headers.get('x-csrf'));
  }
  // A read that says which sign-in its page belongs to is held to it. Asked first: the signature of such a page would
  // not fit either, and that reads as a lost key.
  if (!opts.write && req.headers.has('x-csrf'))
    services().auth.checkCsrf(who, req.headers.get('x-csrf'));
  const checkProof = opts.signed ? openProof(req, who) : null;
  if (!opts.write) {
    checkProof?.(new Uint8Array());
    return null;
  }
  const type = req.headers.get('content-type') ?? '';
  if (opts.binary) {
    // An image upload: the raw bytes, with a hard size limit.
    if (!type.startsWith('image/')) throw new AppError('invalid_image_type', 415);
    const bytes = await readBody(req, opts.binary);
    if (!bytes) throw new AppError('image_too_large', 413);
    checkProof?.(bytes);
    return bytes;
  }
  if (!type.startsWith('application/json')) throw new AppError('invalid', 415);
  const bytes = await readBody(req, MAX_BODY);
  if (!bytes) throw new AppError('too_large', 413);
  checkProof?.(bytes);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw invalid('invalid');
  }
}

/**
 * The shared front of every JSON endpoint: a signed-in caller with the right role, a request from this site
 * (Origin must match the host), the per-session token for anything that changes data, a bounded JSON body,
 * and a typed error answer that never carries internals.
 *
 * A session on a gate phone also signs every call, reads included, with the key of the browser it was started in
 * (known issue 17), so its cookie alone gets no answer. `unsigned` is for the one call that registers that key.
 */
export const api = (
  req: Request,
  opts: { roles: Role[]; write: boolean; binary?: number; unsigned?: true },
  fn: (auth: AuthContext, body: unknown) => Promise<unknown>,
): Promise<Response> =>
  answer(async () => {
    const auth = await currentAuth();
    if (!auth)
      throw new AppError((await revokedPhone()) ? 'device_revoked' : 'unauthenticated', 401);
    if (!opts.roles.includes(auth.role)) throw forbidden();
    const signed = auth.deviceId !== null && !opts.unsigned;
    return fn(auth, await receive(req, auth, { ...opts, signed }));
  });

/** For a phone whose session ended because its device was revoked. The same checks, but there is no signed-in caller. */
export const revokedApi = (
  req: Request,
  fn: (phone: RevokedPhone, body: unknown) => Promise<unknown>,
): Promise<Response> =>
  answer(async () => {
    const phone = await revokedPhone();
    if (!phone) throw new AppError('unauthenticated', 401);
    return fn(phone, await receive(req, phone, { write: true, signed: phone.proofKey !== null }));
  });

export const GUARD_ROLES: Role[] = ['guard', 'building_manager'];
export const asObj = (b: unknown): Record<string, unknown> =>
  b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
