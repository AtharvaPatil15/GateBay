import { wipeCache } from '../gate/offline';

/**
 * Takes away what the guard screen left in this browser: the plate list and its key, the open request, and the saved
 * page, which holds a session token. Entries that were not sent yet stay. It never fails: signing out must not depend on
 * it, and a browser that never opened the guard screen has nothing to clear.
 */
export async function wipePhone(): Promise<void> {
  await Promise.allSettled([wipeList(), wipePages(), wipeRequests()]);
}

async function wipeList(): Promise<void> {
  // Opening the store would create it, so look first where the browser can.
  const known = await indexedDB.databases?.().catch(() => undefined);
  if (known && !known.some((d) => d.name === 'gatebay-gate')) return;
  await wipeCache();
}

async function wipePages(): Promise<void> {
  if (!('caches' in globalThis)) return;
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
}

async function wipeRequests(): Promise<void> {
  for (const k of Object.keys(localStorage)) if (k.startsWith('gb-req')) localStorage.removeItem(k);
}
