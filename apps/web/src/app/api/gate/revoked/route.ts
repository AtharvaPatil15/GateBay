import { services } from '../../../../server/container';
import { asObj, revokedApi } from '../../_lib';

export const dynamic = 'force-dynamic';

/** A phone whose device was revoked hands over the entries it still holds, for the manager to look at (PRD FR-3). */
export const POST = (req: Request) =>
  revokedApi(req, async (phone, body) => {
    await services().gate.quarantine(phone.tokenHash, asObj(body).events);
    return { ok: true };
  });
