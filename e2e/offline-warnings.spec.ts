import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

/**
 * AC-OFF-7 and AC-OFF-8: with no network the guard screen never says "Allowed", says that the blocklist and approvals
 * cannot be checked, and offers to log either decision. Nothing is recorded: no button that saves an event is pressed.
 */
const creds = (() => {
  const txt = readFileSync('.local/credentials.txt', 'utf8');
  const g = txt
    .split('\n')
    .find((l) => l.startsWith('guard'))!
    .trim()
    .split(/\s+/);
  return { email: g[1]!, password: g[2]!, key: txt.match(/Guard device key.*?:\s*(\S+)/)![1]! };
})();

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });
test.afterAll(async () => db.end());

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', creds.email);
  await page.fill('#password', creds.password);
  await page.locator('summary').click();
  await page.fill('#deviceKey', creds.key);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
}

async function check(page: Page, plate: string) {
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
}

async function expectUndecided(page: Page, headline: string) {
  const card = page.locator('.gresult');
  await expect(card.locator('.gh')).toHaveText(headline);
  await expect(card).not.toContainText('Allowed');
  await expect(card).not.toHaveClass(/\bok\b/);
  await expect(card).toContainText('blocklist and company approvals cannot be checked');
  await expect(card).toContainText('so it is logged');
  await expect(card.getByRole('button', { name: 'Let in' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Turn away' })).toBeVisible();
}

test('the offline screen leaves the decision to the guard and says what it cannot check', async ({
  page,
  context,
}) => {
  const registered = (
    await db.query(
      `SELECT v.plate_norm FROM vehicle v
       JOIN company c ON c.id = v.company_id
       JOIN building b ON b.id = v.building_id
       JOIN organisation o ON o.id = b.organisation_id
       WHERE o.sandbox_id IS NULL AND v.active AND c.status='ACTIVE'
         AND (v.valid_until IS NULL OR v.valid_until >= current_date)
         AND NOT EXISTS (SELECT 1 FROM vehicle_inside i WHERE i.building_id=v.building_id AND i.plate_norm=v.plate_norm)
       ORDER BY v.plate_norm DESC LIMIT 1`,
    )
  ).rows[0].plate_norm as string;

  // Wait for the saved plate list itself, not only the database that will hold it.
  const listLoaded = page.waitForResponse((r) => r.url().endsWith('/api/gate/cache') && r.ok());
  await signIn(page);
  await listLoaded;
  await page.waitForTimeout(1000);

  await context.setOffline(true);
  await check(page, 'MH99ZZ9999');
  await expectUndecided(page, 'Not checked: you decide');
  await expect(page.locator('.gresult')).toContainText('Not in the saved list');
  await expect(page.locator('.gbanner').first()).toContainText(
    'blocklist and approvals cannot be checked',
  );

  await check(page, registered);
  await expectUndecided(page, 'Saved as registered: you decide');
  await expect(page.locator('.gresult')).toContainText('may be out of date');

  // A look-alike letter is refused offline too, not dropped to make another plate.
  await check(page, '\u041CH12AB1234');
  await expect(page.locator('.gmsg.err')).toContainText('Use only letters and numbers');
  await expect(page.locator('.gresult')).toHaveCount(0);
});

test('a busy server loses nothing, and the messages follow the chosen language', async ({
  page,
  context,
}) => {
  await signIn(page);
  await expect(page.locator('.gcount')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.selectOption('.gtools select', 'hi');

  // A turn-away, so that no car is left inside for the other tests.
  await context.setOffline(true);
  await page.fill('#gate-plate', 'MH98ZZ9898');
  await page.locator('.gform button[type=submit]').click();
  await page.locator('.gresult .btn:not(.primary)').click();
  await expect(page.locator('.gbanner.warn')).toContainText('1');

  let refused = 0;
  await page.route('**/api/gate/refusals', async (route) => {
    refused++;
    await route.fulfill({ status: 429, contentType: 'text/plain', body: 'Too many requests' });
  });
  const reconnect = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  await context.setOffline(false);
  await reconnect();
  await expect.poll(() => refused).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(page.locator('.gbanner.warn')).toContainText('1');
  await expect(page.locator('.gmsg.err')).toHaveCount(0);

  await page.unroute('**/api/gate/refusals');
  await reconnect();
  await expect(page.locator('.gbanner.warn')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.gmsg.ok')).toHaveText('सभी प्रविष्टियाँ भेज दी गईं');
  // The message already on screen changes with the language too.
  await page.selectOption('.gtools select', 'mr');
  await expect(page.locator('.gmsg.ok')).toHaveText('सर्व नोंदी पाठवल्या');
  await page.selectOption('.gtools select', 'en');
  await expect(page.locator('.gmsg.ok')).toHaveText('All entries sent');
});
