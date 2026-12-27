import { PROOF_HEADER, proofText } from '../../lib/proof';

/** Sends one call to our server. Offline it throws, as fetch does. */
export type Send = (
  path: string,
  call: { method: 'GET' | 'POST'; type?: string; body?: string | Blob },
) => Promise<Response>;

const url64 = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
/** The public half of a key, the way the server stores it. */
export const publicKeyText = async (pair: CryptoKeyPair) =>
  url64(await crypto.subtle.exportKey('spki', pair.publicKey));
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** The code of our own JSON error, or undefined. The answer stays readable for the caller. */
const codeOf = async (res: Response): Promise<unknown> =>
  (
    (await res
      .clone()
      .json()
      .catch(() => null)) as { error?: { code?: unknown } } | null
  )?.error?.code;

/** A weak signal can keep a call waiting for minutes; a guard with a car at the gate cannot. */
const TIME_LIMIT_MS = 8_000;
/** A photo, or a queue of saved entries, takes longer to send and to work through. */
const LONG_LIMIT_MS = 30_000;
const SLOW = ['/api/plates/read', '/api/gate/batch', '/api/gate/revoked'];
const limit = (path: string) =>
  AbortSignal.timeout(SLOW.includes(path) ? LONG_LIMIT_MS : TIME_LIMIT_MS);

/**
 * The way every call of the guard screen goes out. On a gate phone it is signed with a key that never leaves this
 * browser (known issue 17), at the moment it is sent: an entry that waited in the offline queue is signed then, not when
 * it was made. `register` is off when the session is already over (a revoked phone handing over its entries).
 */
export function makeSend(o: {
  csrf: string;
  signed: boolean;
  register: boolean;
  key: () => Promise<CryptoKeyPair>;
}): Send {
  const post = (path: string, body: BodyInit, type: string, extra: Record<string, string> = {}) =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': type, 'x-csrf': o.csrf, ...extra },
      body,
      signal: limit(path),
    });
  // A read carries the token too, so that a tab from an earlier sign-in is told rather than answered for the new one.
  const get = (path: string, extra: Record<string, string> = {}) =>
    fetch(path, { headers: { 'x-csrf': o.csrf, ...extra }, signal: limit(path) });
  if (!o.signed)
    return (path, c) =>
      c.method === 'GET' ? get(path) : post(path, c.body ?? '', c.type ?? 'application/json');

  // The phone's clock may be wrong, so signatures carry the server's time, as last seen in one of its answers.
  let ahead = 0;
  const learnTime = (res: Response) => {
    const at = Date.parse(res.headers.get('date') ?? '');
    if (at) ahead = at - Date.now();
  };

  // Kept for as long as the page is open, so clearing the browser's data does not cut off a guard in mid-shift.
  let pair: CryptoKeyPair | null = null;
  const key = async () => (pair ??= await o.key());

  /** Registers the key once per page. A refusal is handed to every caller; anything else is tried again next time. */
  let ready: Promise<Response | null> | null = null;
  const register = async (): Promise<Response | null> => {
    const publicKey = await publicKeyText(await key());
    const res = await post('/api/gate/key', JSON.stringify({ publicKey }), 'application/json');
    learnTime(res);
    const code = res.status === 401 || res.status === 403 ? await codeOf(res) : undefined;
    if ((res.status === 401 && typeof code === 'string') || code === 'csrf') return res;
    const done = res.ok && ((await res.json().catch(() => null)) as { ok?: unknown } | null)?.ok;
    // A busy server, a proxy or a Wi-Fi sign-in page: the same as no connection, so nothing saved is given up.
    if (done !== true) throw new TypeError('the key could not be registered');
    return null;
  };

  return async (path, c) => {
    // Signing out needs no proof, and a browser that lost its key has to be able to: that is how it gets a new one.
    if (path === '/api/gate/signout') return post(path, c.body ?? '', c.type ?? 'application/json');
    if (o.register) {
      ready ??= register();
      let refused: Response | null;
      try {
        refused = await ready;
      } catch (e) {
        ready = null;
        throw e;
      }
      if (refused) return refused.clone();
    }
    const body = await new Blob(c.body === undefined ? [] : [c.body]).arrayBuffer();
    const bodyHash = hex(await crypto.subtle.digest('SHA-256', body));
    const { privateKey } = await key();
    const go = async () => {
      const at = Date.now() + ahead;
      const text = proofText({ csrf: o.csrf, method: c.method, path, at, bodyHash });
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(text),
      );
      const proof = { [PROOF_HEADER]: `${at}.${url64(signature)}` };
      const res =
        c.method === 'GET'
          ? await get(path, proof)
          : await post(path, body, c.type ?? 'application/json', proof);
      learnTime(res);
      return res;
    };
    const res = await go();
    // The answer brought the right time with it, so a phone with a wrong clock needs one more try.
    return res.status === 401 && (await codeOf(res)) === 'proof_stale' ? go() : res;
  };
}
