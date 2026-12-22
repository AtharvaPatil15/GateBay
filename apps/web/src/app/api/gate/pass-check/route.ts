import { services } from '../../../../server/container';
import { notFound } from '@gatebay/shared';
import { GUARD_ROLES, api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

/** A visitor pass: the guard enters the six-digit code (or a scanned token) and confirms the plate. */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const b = asObj(body);
    const { passes, gate } = services();
    const passId = await passes.resolve(auth, {
      ...(typeof b.code === 'string' ? { code: b.code } : {}),
      ...(typeof b.token === 'string' ? { token: b.token } : {}),
    });
    if (!passId) throw notFound('pass_not_found');
    const look = await gate.lookup(auth, {
      plate: String(b.plate ?? ''),
      gateId: String(b.gateId ?? ''),
      passId,
    });
    return { passId, look };
  });
