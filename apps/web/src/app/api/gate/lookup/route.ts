import { services } from '../../../../server/container';
import { GUARD_ROLES, api, asObj } from '../../_lib';

export const dynamic = 'force-dynamic';

export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const b = asObj(body);
    const look = await services().gate.lookup(auth, {
      plate: String(b.plate ?? ''),
      gateId: String(b.gateId ?? ''),
      ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
      ...(typeof b.passId === 'string' ? { passId: b.passId } : {}),
    });
    // A photo was read earlier: note what the guard confirmed. The decision above used the typed text only, and a
    // failure of this bookkeeping never stops a vehicle from being checked.
    if (typeof b.plateReadId === 'string')
      await services()
        .plates.confirm(auth, b.plateReadId, String(b.plate ?? ''))
        .catch(() => undefined);
    return look;
  });
