import { services } from '../../../../server/container';
import type { EventInput } from '../../../../server/gate';
import { GUARD_ROLES, api, asObj } from '../../_lib';
import { linkPhotos } from '../_photo';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const r = await services().gate.record(auth, asObj(body) as unknown as EventInput);
    linkPhotos(auth, [body], [r]);
    return r;
  });
