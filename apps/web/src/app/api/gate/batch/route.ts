import { services } from '../../../../server/container';
import type { EventInput } from '../../../../server/gate';
import { GUARD_ROLES, api, asObj } from '../../_lib';
import { linkPhotos } from '../_photo';

export const dynamic = 'force-dynamic';

/** Offline sync: events in the order the device recorded them. */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const events = asObj(body).events;
    const results = await services().gate.batch(auth, events as EventInput[]);
    linkPhotos(auth, events as unknown[], results);
    return { results };
  });
