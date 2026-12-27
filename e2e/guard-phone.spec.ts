import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deviceKeyHmac } from '@gatebay/shared';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

/**
 * Known issues 17 and 21 on the real screen: a copied guard cookie is no use in another browser, a browser that lost its
 * key asks for a new sign-in and keeps its entries, and a phone whose device was revoked hands its entries over.
 */
const guard = readFileSync('.local/credentials.txt', 'utf8')
  .split('\n')
  .find((l) => l.startsWith('guard'))!
  .trim()
  .split(/\s+/);
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });
const devices: string[] = [];
test.afterAll(async () => {
  await db.query('DELETE FROM gate_sync_issue WHERE device_id = ANY($1)', [devices]);
  await db.query('DELETE FROM session WHERE device_id = ANY($1)', [devices]);
  await db.query('UPDATE guard_device SET revoked_at = now() WHERE id = ANY($1)', [devices]);
  await db.end();
});

/** A device of its own for each test, so that revoking it leaves the other tests alone. */
async function newDevice(): Promise<{ id: string; key: string }> {
  const key = randomBytes(24).toString('base64url');
  const r = await db.query(
    `INSERT INTO guard_device (building_id, label, key_hmac)
     SELECT b.id, 'e2e phone', $1 FROM building b JOIN organisation o ON o.id = b.organisation_id
      WHERE o.sandbox_id IS NULL ORDER BY b.created_at LIMIT 1 RETURNING id`,
    [deviceKeyHmac(process.env.APP_SECRET!, key)],
  );
  devices.push(r.rows[0].id as string);
  return { id: r.rows[0].id as string, key };
}
/** What the manager's button does: the device and its sessions, in one step. */
const revoke = (id: string) =>
  db.query(
    `WITH d AS (UPDATE guard_device SET revoked_at = now() WHERE id = $1)
     UPDATE session SET revoked_at = now() WHERE device_id = $1`,
    [id],
  );

async function signIn(page: Page, key: string, online = true) {
  await page.goto('/login');
  await page.fill('#email', guard[1]!);
  await page.fill('#password', guard[2]!);
  await page.locator('summary').click();
  await page.fill('#deviceKey', key);
  const listLoaded = online
    ? page.waitForResponse((r) => r.url().endsWith('/api/gate/cache') && r.ok())
    : null;
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
  await listLoaded;
}
const plate = () => `MH97QX${1000 + Math.floor(Math.random() * 8999)}`;
/** Turns a vehicle away with no network, so one entry waits on the phone and no car is left inside. */
async function turnAwayOffline(page: Page, text: string) {
  await page.context().setOffline(true);
  await page.fill('#gate-plate', text);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.getByRole('button', { name: 'Turn away' }).click();
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');
}
const reconnect = async (page: Page) => {
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
};
/** The guard closed the page while offline and opens it again with a network. */
async function openAgain(page: Page) {
  await page.goto('about:blank');
  await page.context().setOffline(false);
  // The service worker notices the network a moment later than the page does.
  await expect(async () => void (await page.goto('/gate'))).toPass();
}

test('a copied guard cookie gets nothing in another browser, and the phone goes on', async ({
  page,
  browser,
  baseURL,
}) => {
  const { key } = await newDevice();
  // Copied at once, before the phone's own page has made a single call.
  await page.route('**/api/**', (r) => r.abort());
  await signIn(page, key, false);
  const other = await browser.newContext({ baseURL: baseURL! });
  await other.addCookies(await page.context().cookies());
  const thief = await other.newPage();
  const answers: number[] = [];
  thief.on('response', (r) => {
    if (r.url().includes('/api/')) answers.push(r.status());
  });
  await thief.goto('/gate');
  await expect(thief.locator('.gmsg.err')).toContainText('belongs to another browser');
  await thief.waitForLoadState('networkidle');
  expect(answers.length).toBeGreaterThan(0);
  expect(new Set(answers)).toEqual(new Set([401]));
  await other.close();

  await page.unroute('**/api/**');
  await page.reload();
  await expect(page.getByText('No connection')).toHaveCount(0);
  await page.fill('#gate-plate', plate());
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult')).toBeVisible();
});

test('a browser that lost its key asks for a new sign-in, and the waiting entry survives it', async ({
  page,
}) => {
  const { id, key } = await newDevice();
  const away = plate();
  await signIn(page, key);
  await turnAwayOffline(page, away);
  await page.evaluate(
    () =>
      new Promise<void>((ok) => {
        const r = indexedDB.open('gatebay-gate', 1);
        r.onsuccess = () => {
          const tx = r.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').delete('proof');
          tx.oncomplete = () => ok(r.result.close());
        };
      }),
  );
  await openAgain(page);
  await expect(page.locator('.gmsg.err')).toContainText('Sign out and sign in again');
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');

  // Its entry cannot be sent from this sign-in, so sign-out says that it stays.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('.gleave')).toContainText('not sent yet');
  await page.getByRole('button', { name: 'Sign out anyway' }).click();
  await page.waitForURL(/\/login/);
  await signIn(page, key);
  await expect(page.locator('.gbanner.warn')).toHaveCount(0);
  const saved = await db.query(
    'SELECT result FROM gate_event WHERE plate_norm = $1 AND device_id = $2',
    [away, id],
  );
  expect(saved.rows).toEqual([{ result: 'TURNED_AWAY' }]);
});

for (const reopened of [false, true])
  test(`a revoked phone hands its entry to the manager, ${reopened ? 'opened again later' : 'with the screen still open'}`, async ({
    page,
  }) => {
    const { id, key } = await newDevice();
    const away = plate();
    await signIn(page, key);
    await turnAwayOffline(page, away);
    await revoke(id);
    if (reopened) {
      await openAgain(page);
    } else await reconnect(page);

    await expect(page.locator('.gresult.deny')).toContainText('taken off the gate');
    await expect(page.locator('.gmsg.ok')).toContainText('1 saved entries were passed');
    const issue = () =>
      db
        .query('SELECT kind, direction, plate_norm FROM gate_sync_issue WHERE device_id = $1', [id])
        .then((r) => r.rows);
    expect(await issue()).toEqual([{ kind: 'REVOKED_DEVICE', direction: null, plate_norm: away }]);
    expect((await db.query('SELECT 1 FROM gate_event WHERE device_id = $1', [id])).rowCount).toBe(
      0,
    );

    // Nothing is left on the phone: no entry, no plate list.
    const left = await page.evaluate(
      () =>
        new Promise<unknown>((ok) => {
          const r = indexedDB.open('gatebay-gate', 1);
          r.onsuccess = () => {
            const tx = r.result.transaction(['events', 'kv']);
            const events = tx.objectStore('events').count();
            const list = tx.objectStore('kv').get('plates');
            tx.oncomplete = () => ok({ events: events.result, list: list.result === undefined });
          };
        }),
    );
    expect(left).toEqual({ events: 0, list: true });
    await page.reload();
    await expect(page.locator('.gresult.deny')).toContainText('taken off the gate');
    expect(await issue()).toHaveLength(1);

    // With a new device key the same phone works again.
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.waitForURL(/\/login/);
    await signIn(page, (await newDevice()).key);
    await expect(page.locator('.gcount')).toBeVisible();
  });
