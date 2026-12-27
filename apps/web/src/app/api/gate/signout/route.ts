import { cookies } from 'next/headers';
import { services } from '../../../../server/container';
import { SESSION_COOKIE } from '../../../../server/session';
import { GUARD_ROLES, api } from '../../_lib';

export const dynamic = 'force-dynamic';

/**
 * Sign-out from the guard screen. A call rather than a form, so the phone is wiped only once the server has confirmed it
 * (PRD FR-13). Unsigned, like the form: a browser that lost its key has to be able to sign out to get a new one.
 */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true, unsigned: true }, async (auth) => {
    await services().auth.logout(auth);
    (await cookies()).delete(SESSION_COOKIE);
    return { ok: true };
  });
