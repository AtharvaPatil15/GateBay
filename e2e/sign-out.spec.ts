import { expect, test, type Page } from '@playwright/test';

/**
 * The guard screen keeps an encrypted plate list, its key and a copy of the page on the phone. All three go when the
 * person signs out, from whichever page, and when the sign-in page opens. Entries that were not sent yet stay.
 */
async function onPhone(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((done, fail) => {
      const r = indexedDB.open('gatebay-gate');
      r.onsuccess = () => done(r.result);
      r.onerror = () => fail(r.error);
    });
    const read = <T>(store: string, all: 'getAll' | 'getAllKeys') =>
      new Promise<T[]>((done) => {
        const r = db.transaction(store).objectStore(store)[all]();
        r.onsuccess = () => done(r.result as T[]);
      });
    const out = {
      kept: await read<string>('kv', 'getAllKeys'),
      unsent: (await read<{ plate: string }>('events', 'getAll')).map((e) => e.plate),
      page: Boolean(await caches.match('/gate')),
      request: Object.keys(localStorage).filter((k) => k.startsWith('gb-req')),
    };
    db.close();
    return out;
  });
}

/** A guard whose phone holds everything, with one entry that could not be sent. */
async function guardWithPhone(page: Page) {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload(); // the worker is in charge now and keeps the page
  await expect
    .poll(async () => {
      const p = await onPhone(page);
      return p.page && p.kept.includes('plates') && p.kept.includes('key');
    })
    .toBe(true);
  // Leave the guard screen, so it does not send the entry itself.
  await page.goto('/account');
  await page.evaluate(async () => {
    localStorage.setItem('gb-req', '{}');
    const db = await new Promise<IDBDatabase>((done) => {
      const r = indexedDB.open('gatebay-gate');
      r.onsuccess = () => done(r.result);
    });
    await new Promise<void>((done) => {
      const tx = db.transaction('events', 'readwrite');
      tx.objectStore('events').add({ plate: 'MH12SO0001', occurredAt: new Date().toISOString() });
      tx.oncomplete = () => done();
    });
    db.close();
  });
}
// 'proof' is this browser's signing key: it cannot be exported and opens nothing without a session, so it stays.
const CLEAN = { kept: ['owner', 'proof'], unsent: ['MH12SO0001'], page: false, request: [] };

test('signing out from the account page clears the phone and keeps unsent entries', async ({
  page,
}) => {
  await guardWithPhone(page);
  // Cleared before the server is asked, not only by the sign-in page afterwards.
  let first: Awaited<ReturnType<typeof onPhone>> | undefined;
  await page.route('**/account', async (route) => {
    if (route.request().method() === 'POST') first ??= await onPhone(page);
    await route.continue();
  });
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.waitForURL(/\/login/);
  expect(first).toEqual(CLEAN);
  expect(await onPhone(page)).toEqual(CLEAN);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login/);
});

test('the sign-in page clears the phone when a session ended by itself', async ({ page }) => {
  await guardWithPhone(page);
  await page.context().clearCookies();
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => onPhone(page)).toEqual(CLEAN);
});

test('a page from an earlier sign-in says so instead of failing', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await page.goto('/blocklist');
  await page.locator('details.add > summary').click();
  await page.locator('#b-plate').fill('MH12OF0001');

  // The same person, signed in again in another tab.
  const other = await context.newPage();
  await other.goto('/overview');
  await other.getByRole('button', { name: 'Company admin' }).click();
  await other.waitForURL(/\/requests/);
  await other.getByRole('button', { name: 'Building manager' }).click();
  await other.waitForURL(/\/overview/);
  await other.close();

  await page.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(page.locator('.msg.err')).toHaveText('The page was out of date. Try again.');
  await expect(page.locator('#b-plate')).toHaveValue('MH12OF0001');
  await page.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(page.locator('.msg.ok')).toHaveText('Added.');
});
