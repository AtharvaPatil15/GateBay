import { services } from '../../../../server/container';
import type { EventInput } from '../../../../server/gate';
import { GUARD_ROLES, api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, (auth, body) =>
    services().gate.record(auth, asObj(body) as unknown as EventInput),
  );
