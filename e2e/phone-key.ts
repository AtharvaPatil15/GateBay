import { createHash } from 'node:crypto';
import type { APIResponse, Page } from '@playwright/test';
import { PROOF_HEADER, proofText } from '../apps/web/src/lib/proof';

/**
 * Calls the API as a script that sits next to the guard screen would: with the cookies of the page's browser, and signed
 * with the key that browser keeps (known issue 17). The key cannot leave the page, so the signature is made there.
 */
export async function signedCall(
  page: Page,
  csrf: string,
  method: 'GET' | 'POST',
  path: string,
  body: object | string | Buffer = '',
  headers: Record<string, string> = {},
): Promise<APIResponse> {
  const raw = Buffer.isBuffer(body)
    ? body
    : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const at = Date.now();
  const bodyHash = createHash('sha256').update(raw).digest('hex');
  const signature = await page.evaluate(async (text) => {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open('gatebay-gate', 1);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const pair = await new Promise<CryptoKeyPair>((ok) => {
      const r = db.transaction('kv').objectStore('kv').get('proof');
      r.onsuccess = () => ok(r.result as CryptoKeyPair);
    });
    db.close();
    const s = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode(text),
    );
    return Array.from(new Uint8Array(s));
  }, proofText({ csrf, method, path, at, bodyHash }));
  return page.request.fetch(path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-csrf': csrf,
      [PROOF_HEADER]: `${at}.${Buffer.from(signature).toString('base64url')}`,
      ...headers,
    },
    ...(method === 'GET' ? {} : { data: raw }),
  });
}
