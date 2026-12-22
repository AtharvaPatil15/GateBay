import { services } from '../../../../server/container';
import { MAX_BYTES } from '../../../../server/reader/image';
import { GUARD_ROLES, api } from '../../_lib';

export const dynamic = 'force-dynamic';

/** A guard sends a photo (raw image bytes) and gets a suggestion back; a reader that is down is a normal answer. */
export const POST = (req: Request) =>
  api(req, { roles: GUARD_ROLES, write: true, binary: MAX_BYTES }, (auth, body) =>
    services().plates.read(auth, body as Buffer),
  );
