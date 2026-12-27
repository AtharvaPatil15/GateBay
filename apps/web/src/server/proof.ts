import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { AppError } from '@gatebay/shared';
import { PROOF_HEADER, proofText } from '../lib/proof';

/** How far the time in a signature may be from ours. The page works in our time, so this only covers a slow network. */
export const PROOF_WINDOW_MS = 120_000;

const refused = (why: 'missing' | 'stale' | 'invalid' | 'unregistered') =>
  new AppError(`proof_${why}`, 401);

function publicKey(text: string): KeyObject | null {
  try {
    const k = createPublicKey({
      key: Buffer.from(text, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    return k.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? k : null;
  } catch {
    return null;
  }
}

/** A P-256 public key as sent by the page, written the one way it is stored, or null when it is anything else. */
export function readPublicKey(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 200) return null;
  const k = publicKey(input);
  return k ? k.export({ format: 'der', type: 'spki' }).toString('base64url') : null;
}

/**
 * Checks that a request was signed by the browser that holds the session's key. The time is checked as soon as the
 * request arrives, before its body is read, so a photo on a slow line does not grow stale on the way.
 */
export function openProof(
  req: Request,
  who: { csrf: string; proofKey?: string | null },
  now = Date.now(),
): (body: Uint8Array) => void {
  const header = req.headers.get(PROOF_HEADER);
  if (!header) throw refused('missing');
  const key = who.proofKey ? publicKey(who.proofKey) : null;
  if (!key) throw refused('unregistered');
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{86})$/.exec(header);
  if (!m) throw refused('invalid');
  const at = Number(m[1]);
  if (Math.abs(now - at) > PROOF_WINDOW_MS) throw refused('stale');
  const url = new URL(req.url);
  return (body) => {
    const text = proofText({
      csrf: who.csrf,
      method: req.method,
      path: url.pathname + url.search,
      at,
      bodyHash: createHash('sha256').update(body).digest('hex'),
    });
    const ok = verify(
      'sha256',
      Buffer.from(text),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(m[2]!, 'base64url'),
    );
    if (!ok) throw refused('invalid');
  };
}
