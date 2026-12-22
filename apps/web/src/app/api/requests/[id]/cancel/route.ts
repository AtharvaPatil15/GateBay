import { services } from '../../../../../server/container';
import { GUARD_ROLES, api } from '../../../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth) => ({
    cancelled: await services().requests.cancel(auth, (await ctx.params).id),
  }));
