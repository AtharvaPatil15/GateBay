import { services } from '../../../../server/container';
import { GUARD_ROLES, api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const b = asObj(body);
    // A photo was read earlier: note what the guard confirmed. The decision uses `plate` (the confirmed text) only.
    if (typeof b.plateReadId === 'string')
      await services().plates.confirm(auth, b.plateReadId, String(b.plate ?? ''));
    return services().gate.lookup(auth, {
      plate: String(b.plate ?? ''),
      gateId: String(b.gateId ?? ''),
      ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
      ...(typeof b.passId === 'string' ? { passId: b.passId } : {}),
    });
  });
