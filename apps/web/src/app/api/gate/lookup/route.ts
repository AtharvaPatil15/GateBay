import { services } from '../../../../server/container';
import { GUARD_ROLES, api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, (auth, body) => {
    const b = asObj(body);
    return services().gate.lookup(auth, {
      plate: String(b.plate ?? ''),
      gateId: String(b.gateId ?? ''),
      ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
      ...(typeof b.passId === 'string' ? { passId: b.passId } : {}),
    });
  });
