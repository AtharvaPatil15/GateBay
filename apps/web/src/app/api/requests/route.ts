import { services } from '../../../server/container';
import { DEMO_PURPOSES } from '../../../server/demo';
import { GUARD_ROLES, api, asObj } from '../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, (auth, body) => {
    const b = asObj(body);
    return services().requests.create(auth, {
      plate: String(b.plate ?? ''),
      companyId: String(b.companyId ?? ''),
      // In a demo sandbox only the fixed wording is kept, so the demo cannot carry text a visitor wrote (DEMO-9).
      purpose:
        typeof b.purpose === 'string' &&
        (!auth.sandbox || (DEMO_PURPOSES as readonly string[]).includes(b.purpose))
          ? b.purpose
          : '',
    });
  });
