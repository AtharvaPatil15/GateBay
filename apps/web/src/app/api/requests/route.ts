import { services } from '../../../server/container';
import { GUARD_ROLES, api, asObj } from '../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, (auth, body) => {
    const b = asObj(body);
    return services().requests.create(auth, {
      plate: String(b.plate ?? ''),
      companyId: String(b.companyId ?? ''),
      purpose: typeof b.purpose === 'string' ? b.purpose : '',
    });
  });
