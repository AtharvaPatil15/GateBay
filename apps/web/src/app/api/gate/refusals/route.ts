import { services } from '../../../../server/container';
import { GUARD_ROLES, api, asObj } from '../../_lib';
import { linkPhotos } from '../_photo';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const b = asObj(body);
    const r = await services().gate.turnAway(
      auth,
      {
        clientEventId: String(b.clientEventId ?? ''),
        gateId: String(b.gateId ?? ''),
        plate: String(b.plate ?? ''),
        ...(typeof b.occurredAt === 'string' ? { occurredAt: new Date(b.occurredAt) } : {}),
      },
      b.replay === true,
    );
    linkPhotos(auth, [body], [r]);
    return r;
  });
