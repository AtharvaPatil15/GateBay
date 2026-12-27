import { services } from '../../../../server/container';
import type { EventInput } from '../../../../server/gate';
import { GUARD_ROLES, api, asObj } from '../../_lib';
import { linkPhotos } from '../_photo';

export const dynamic = 'force-dynamic';

/**
 * Offline sync: events in the order the device recorded them. `sentAt` is the phone's own clock at the moment of sending
 * (ISO 8601, optional); the server uses it to correct the times of a phone whose clock is wrong. An event may bring its
 * own `clockShiftMs` instead, or `clockUncertain: true` when the phone cannot tell (see clockInput in server/gate.ts).
 */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true }, async (auth, body) => {
    const { events, sentAt } = asObj(body);
    const results = await services().gate.batch(auth, events as EventInput[], sentAt);
    linkPhotos(auth, events as unknown[], results);
    return { results };
  });
