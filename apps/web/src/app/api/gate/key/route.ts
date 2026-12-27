import { services } from '../../../../server/container';
import { api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

/** The gate page registers the public half of this browser's key for the session. The first one stays. */
export const POST = (req: Request) =>
  api(req, { roles: ['guard'], write: true, unsigned: true }, async (auth, body) => {
    await services().auth.registerSessionKey(auth, asObj(body).publicKey);
    return { ok: true };
  });
