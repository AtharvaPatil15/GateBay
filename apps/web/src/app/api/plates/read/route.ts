import { AppError } from '@gatebay/shared';
import { services } from '../../../../server/container';
import { MAX_BYTES } from '../../../../server/reader/image';
import { GUARD_ROLES, api } from '../../_lib';

export const dynamic = 'force-dynamic';

/** A guard sends a photo (raw image bytes) and gets a suggestion back; a reader that is down is a normal answer. */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true, binary: MAX_BYTES }, (auth, body) => {
    // In a demo sandbox only the built-in sample photos are read.
    if (auth.sandbox && !services().demo.isSample(body as Buffer))
      throw new AppError('demo_samples_only', 403);
    return services().plates.read(auth, body as Buffer);
  });
