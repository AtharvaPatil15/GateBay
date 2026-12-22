import { services } from '../../../../server/container';
import { GUARD_ROLES, api } from '../../_lib';

export const dynamic = 'force-dynamic';

export const GET = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: false }, async (auth) => ({
    plates: await services().gate.offlineCache(auth),
  }));
