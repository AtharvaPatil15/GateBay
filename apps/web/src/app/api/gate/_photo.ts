import 'server-only';
import { after } from 'next/server';
import type { AuthContext } from '../../../server/auth/types';
import { services } from '../../../server/container';
import type { EventResult } from '../../../server/gate';
import { asObj } from '../_lib';

const SAVED = new Set(['accepted', 'accepted_flagged', 'duplicate']);

/**
 * Links photos to the events just saved. It runs after the answer has been sent and swallows its own failures, so a
 * vehicle never waits for it and an event never fails because of it.
 */
export function linkPhotos(auth: AuthContext, sent: unknown[], results: EventResult[]): void {
  const pairs = results.flatMap((r, i) => {
    const id = asObj(sent[i]).plateReadId;
    return SAVED.has(r.status) && typeof id === 'string'
      ? [{ id, clientEventId: r.clientEventId }]
      : [];
  });
  if (pairs.length === 0) return;
  after(async () => {
    // One at a time, so a long offline queue does not take every database connection.
    for (const p of pairs)
      await services()
        .plates.link(auth, p.id, p.clientEventId)
        .catch(() => console.error('a photo could not be linked to its gate event'));
  });
}
