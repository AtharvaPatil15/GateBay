import { services } from '../../../../server/container';
import { GUARD_ROLES, api } from '../../_lib';

export const dynamic = 'force-dynamic';

/** The guard polls this every two seconds while a request is open (FR-17). */
export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  api(req, { roles: GUARD_ROLES, write: false }, async (auth) =>
    services().requests.get(auth, (await ctx.params).id),
  );
