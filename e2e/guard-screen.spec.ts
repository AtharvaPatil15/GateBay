import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import pg from 'pg';

/**
 * The guard screen when things go wrong: a server that is busy, a Wi-Fi sign-in page, a signal too weak to answer, two
 * people on one phone, several requests at once, signing out too early, and a tab that was left open.
 */
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });
test.afterAll(async () => db.end());

const plate = (start: string) => start + String(Math.floor(1000 + Math.random() * 9000));
/** MH01GS1234 as the screen shows it: MH 01 GS 1234. */
const spaced = (p: string) => `${p.slice(0, 2)} ${p.slice(2, 4)} ${p.slice(4, 6)} ${p.slice(6)}`;
const card = (page: Page, p: string) => page.locator('.gresult', { hasText: spaced(p) });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function startDemo(page: Page) {
  const listLoaded = page.waitForResponse((r) => r.url().endsWith('/api/gate/cache') && r.ok());
  await page.goto('/demo');
  await button(page, 'Start the demo').click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  await listLoaded;
  await page.waitForLoadState('networkidle');
}
async function check(page: Page, p: string) {
  await page.fill('#gate-plate', p);
  await button(page, 'Check').click();
}
async function ask(page: Page, p: string) {
  await check(page, p);
  await page.selectOption('#ask-company', { index: 1 });
  await button(page, 'Ask the company').click();
  await expect(card(page, p)).toContainText('Waiting for');
}
/** The company answers through the link in its message, in a browser of its own. */
async function answer(browser: Browser, page: Page, p: string, how: 'Approve' | 'Decline') {
  const { rows } = await db.query(
    `SELECT n.body_rendered b FROM notification n JOIN access_request r ON r.id = n.access_request_id
      WHERE r.plate_norm = $1 AND n.channel = 'EMAIL' ORDER BY n.created_at DESC LIMIT 1`,
    [p],
  );
  const other = await browser.newPage();
  await other.goto(new URL(/\/r\/[\w-]+/.exec(rows[0].b as string)![0], page.url()).href);
  await other.getByRole('button', { name: how }).click();
  await other.waitForURL(/done=/);
  await other.close();
}
const results = async (p: string) =>
  (
    await db.query('SELECT result FROM gate_event WHERE plate_norm = $1 ORDER BY created_at', [p])
  ).rows.map((r) => r.result as string);
/** What the phone holds: the plates that wait to be sent, and whether the saved list is still there. */
const onPhone = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ waiting: string[]; list: boolean }>((ok) => {
        const r = indexedDB.open('gatebay-gate', 1);
        r.onsuccess = () => {
          const tx = r.result.transaction(['events', 'kv']);
          const all = tx.objectStore('events').getAll();
          const list = tx.objectStore('kv').get('plates');
          tx.oncomplete = () => {
            r.result.close();
            ok({
              waiting: (all.result as { plate: string }[]).map((e) => e.plate),
              list: list.result !== undefined,
            });
          };
        };
      }),
  );
/** Whose phone this is, as the screen marked it: user and building. */
const markedFor = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((ok) => {
        const r = indexedDB.open('gatebay-gate', 1);
        r.onsuccess = () => {
          const tx = r.result.transaction('kv');
          const owner = tx.objectStore('kv').get('owner');
          tx.oncomplete = () => {
            r.result.close();
            ok(owner.result as string);
          };
        };
      }),
  );
const reconnect = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
const busy = (r: Route) => r.fulfill({ status: 503, body: 'busy' });
/** The same person signs in again in another tab of this browser. */
async function signInAgain(page: Page) {
  const other = await page.context().newPage();
  await other.goto('/gate');
  await button(other, 'Building manager').click();
  await other.waitForURL(/\/overview/);
  await button(other, 'Guard').click();
  await other.waitForURL(/\/gate/);
  await other.waitForLoadState('networkidle');
}

const trouble: [string, (r: Route) => Promise<void>][] = [
  ['a server error', (r) => r.fulfill({ status: 500, json: { error: { code: 'internal' } } })],
  [
    'a Wi-Fi sign-in page',
    (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Welcome</h1>' }),
  ],
];
for (const [name, fail] of trouble)
  test(`${name} counts as no network for every step at the gate`, async ({ page }) => {
    await startDemo(page);
    const car = plate('MH01GS');

    // Asking a company: the server knew the car a moment ago, and then answers no more.
    await check(page, car);
    await page.selectOption('#ask-company', { index: 1 });
    await page.route('**/api/{gate,plates}/**', fail);
    await page.route('**/api/requests', fail);
    await button(page, 'Ask the company').click();
    await expect(page.locator('.gmsg.err')).toContainText('No connection');
    await expect(page.locator('.gbanner').first()).toContainText('No connection');

    // The plate check falls back to the saved list, and the guard decides.
    await check(page, car);
    await expect(page.locator('.gresult .gh')).toHaveText('Not checked: you decide');
    await button(page, 'Turn away').click();
    await expect(page.locator('.gmsg')).toContainText('Saved on this phone');
    await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');

    // A visitor pass cannot be checked, and says so.
    await page.fill('#gate-plate', car);
    await page.fill('#pass-code', '123456');
    await button(page, 'Check pass').click();
    await expect(page.locator('.gmsg.err')).toContainText('pass cannot be checked offline');

    await page.unrouteAll();
    await reconnect(page);
    await expect(page.locator('.gbanner')).toHaveCount(0);
    expect(await results(car)).toEqual(['TURNED_AWAY']);

    // A photo, last: it needs the screen to believe in the network again.
    await page.route('**/api/plates/read', fail);
    await page.locator('details.samples').evaluate((d: HTMLDetailsElement) => (d.open = true));
    await button(page, 'Sample photo 1').click();
    await expect(page.locator('.gmsg.err')).toContainText('No connection. Type the plate');
  });

test('a signal too weak to answer does not hold up the guard', async ({ page }) => {
  await startDemo(page);
  await page.route('**/api/gate/**', () => undefined); // sent, and never answered
  const car = plate('MH01GW');
  await check(page, car);
  await expect(page.locator('.gresult .gh')).toHaveText('Not checked: you decide', {
    timeout: 12_000,
  });
  await button(page, 'Turn away').click();
  await expect(page.locator('.gmsg')).toContainText('Saved on this phone', { timeout: 12_000 });
});

test('the no-connection notice stays until the server really answers', async ({ page }) => {
  await startDemo(page);
  await page.route('**/api/gate/**', busy);
  await check(page, plate('MH01GN'));
  await expect(page.locator('.gbanner')).toContainText('No connection');
  // The phone thinks it is back; the server is not.
  await reconnect(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('.gbanner')).toContainText('No connection');
  await page.unrouteAll();
  await reconnect(page);
  await expect(page.locator('.gbanner')).toHaveCount(0);
});

test('entries of another person are kept, counted, and sent when that person is back', async ({
  page,
}) => {
  await startDemo(page);
  // A demo building has two guards, and "Guard" may sign in either. Here the one who comes back has to be the first.
  const [user, building] = (await markedFor(page)).split(':');
  await db.query(
    "DELETE FROM membership WHERE role = 'guard' AND building_id = $1 AND user_id <> $2",
    [building, user],
  );
  const car = plate('MH01GP');
  await page.route('**/api/gate/refusals', busy);
  await check(page, car);
  await button(page, 'Turn away').click();
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');

  // A manager opens the guard screen on the same phone.
  await button(page, 'Building manager').click();
  await page.waitForURL(/\/overview/);
  await page.unrouteAll();
  await page.goto('/gate');
  await expect(page.locator('.gbanner')).toContainText('1 saved entries of another person');
  await expect(page.locator('.gbanner.warn')).toHaveCount(0);
  expect((await onPhone(page)).waiting).toEqual([car]);
  expect(await results(car)).toEqual([]);

  await button(page, 'Guard').click();
  await expect.poll(() => results(car)).toEqual(['TURNED_AWAY']);
  await expect(page.locator('.gbanner')).toHaveCount(0);
  expect((await onPhone(page)).waiting).toEqual([]);
});

test('two requests stay side by side, and each card can be closed without a false refusal', async ({
  page,
  browser,
}) => {
  await startDemo(page);
  const [first, second] = [plate('MH01GA'), plate('MH01GB')];
  await ask(page, first);
  await ask(page, second);
  await expect(card(page, first)).toContainText('Waiting for');
  await page.reload();
  await expect(card(page, first)).toContainText('Waiting for');
  await expect(card(page, second)).toContainText('Waiting for');

  await answer(browser, page, second, 'Decline');
  await expect(card(page, second)).toContainText('Declined by the company', { timeout: 15_000 });
  await card(page, second).getByRole('button', { name: 'Close' }).click();
  await expect(card(page, second)).toHaveCount(0);
  expect(await results(second)).toEqual([]);

  // The guard cancels the other one by mistake: that is no reason to log a refusal.
  await card(page, first).getByRole('button', { name: 'Cancel the request' }).click();
  await expect(card(page, first)).toContainText('Request cancelled');
  await expect(card(page, first).getByRole('button', { name: 'Turn away' })).toHaveCount(0);
  await card(page, first).getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.gresult')).toHaveCount(0);
  expect(await results(first)).toEqual([]);
});

test('a declined car is turned away once', async ({ page, browser }) => {
  await startDemo(page);
  const car = plate('MH01GD');
  await ask(page, car);
  await answer(browser, page, car, 'Decline');
  await expect(card(page, car)).toContainText('Declined', { timeout: 15_000 });
  await card(page, car).getByRole('button', { name: 'Turn away' }).click();
  await expect(card(page, car)).toHaveCount(0);
  expect(await results(car)).toEqual(['TURNED_AWAY']);
});

test('an approval is followed until it is used, taken back or run out', async ({
  page,
  browser,
}) => {
  await startDemo(page);
  const [used, revoked, late] = [plate('MH01GU'), plate('MH01GR'), plate('MH01GL')];
  for (const car of [used, revoked, late]) {
    await ask(page, car);
    await answer(browser, page, car, 'Approve');
    await expect(card(page, car)).toContainText('Approved', { timeout: 15_000 });
  }
  // Let in from a new check of the plate, not from the card.
  await check(page, used);
  await expect(card(page, used).locator('.gh')).toHaveText('Allowed');
  await card(page, used).getByRole('button', { name: 'Let in' }).click();
  await expect(page.locator('.gmsg.ok')).toContainText('Entry recorded');
  await expect(card(page, used)).toHaveCount(0);

  const change = (what: string, p: string) =>
    db.query(`UPDATE access_request SET ${what} WHERE plate_norm = $1`, [p]);
  await change("status = 'REVOKED'", revoked);
  await expect(card(page, revoked)).toContainText('Approval taken back', { timeout: 15_000 });
  await expect(card(page, revoked).getByRole('button', { name: 'Let in' })).toHaveCount(0);

  await change("admit_until = now() - interval '1 minute'", late);
  await expect(card(page, late)).toContainText('The approval has run out', { timeout: 15_000 });
  await expect(card(page, late).getByRole('button', { name: 'Let in' })).toHaveCount(0);
});

test('signing out without a network changes nothing on the phone', async ({ page, context }) => {
  await startDemo(page);
  await context.setOffline(true);
  await button(page, 'Sign out').click();
  await expect(page.locator('.gleave')).toContainText('cannot be signed out');
  expect((await onPhone(page)).list).toBe(true);
  await button(page, 'Try again').click();
  await expect(page.locator('.gleave')).toContainText('cannot be signed out');
  expect((await onPhone(page)).list).toBe(true);
  await button(page, 'Stay signed in').click();
  await check(page, 'KA47K7489');
  await expect(page.locator('.gresult .gh')).toHaveText('Saved as registered: you decide');

  await context.setOffline(false);
  await button(page, 'Sign out').click();
  await page.waitForURL(/\/login/);
  expect(await onPhone(page)).toEqual({ waiting: [], list: false });
  await page.goto('/gate');
  await expect(page).toHaveURL(/\/login/);
});

test('signing out sends what waits first, and says so when something stays', async ({ page }) => {
  await startDemo(page);
  const [stays, goes] = [plate('MH01GO'), plate('MH01GQ')];
  await page.route('**/api/gate/refusals', busy);
  await check(page, stays);
  await button(page, 'Turn away').click();
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');
  await button(page, 'Sign out').click();
  await expect(page.locator('.gleave')).toContainText('1 entries on this phone are not sent yet');
  await button(page, 'Sign out anyway').click();
  await page.waitForURL(/\/login/);
  expect(await onPhone(page)).toEqual({ waiting: [stays], list: false });

  // Another visitor, whose entry can be sent in the end: no question asked.
  await page.unrouteAll();
  await startDemo(page);
  await page.route('**/api/gate/refusals', busy, { times: 1 });
  await check(page, goes);
  await button(page, 'Turn away').click();
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');
  await button(page, 'Sign out').click();
  await page.waitForURL(/\/login/);
  expect(await results(goes)).toEqual(['TURNED_AWAY']);
});

test('a tab from an earlier sign-in says so and leaves the saved data alone', async ({ page }) => {
  await startDemo(page);
  await signInAgain(page);
  await check(page, 'KA47K7489');
  await expect(page.locator('.gstale')).toContainText('signed in again in another tab');
  await expect(page.locator('.gmsg.err')).toHaveCount(0);
  expect((await onPhone(page)).list).toBe(true);
  await button(page, 'Load the page again').click();
  await expect(page.locator('.gstale')).toHaveCount(0);
  await check(page, 'KA47K7489');
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
});

test('an old tab that only reads says so too', async ({ page }) => {
  await startDemo(page);
  await signInAgain(page);
  await button(page, 'Refresh').click();
  await expect(page.locator('.gstale')).toContainText('signed in again in another tab');
  expect((await onPhone(page)).list).toBe(true);
});

test('an entry is not thrown away because the clock of the phone jumped forward', async ({
  page,
}) => {
  await startDemo(page);
  const car = plate('MH01GJ');
  await page.route('**/api/gate/refusals', busy);
  await check(page, car);
  await button(page, 'Turn away').click();
  await expect(page.locator('.gbanner.warn')).toContainText('1 not synced');
  // A slow clock is put right: by the phone's own reckoning the entry is now four days old.
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 96 * 3600_000;
  });
  await page.unrouteAll();
  await reconnect(page);
  // What happens to it is for the server to say.
  await expect.poll(() => results(car)).toEqual(['TURNED_AWAY']);
  await expect(page.locator('.gbanner.warn')).toHaveCount(0);
});
