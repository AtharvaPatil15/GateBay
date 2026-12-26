import { expect, test } from '@playwright/test';
import pg from 'pg';
import { setPassword, signIn, signInAsPlatformAdmin } from './platform-admin';

/**
 * AC-AUTH-12: from the operator's command to a manager signed in to a new building, all on screen. Also what a platform
 * admin cannot open, and that nobody else gets the page.
 */
const run = Date.now().toString(36);
const ORG = `Harbour Estates ${run}`;
const ADMIN = `ops.${run}@example.com`;
const MANAGER = `mina.${run}@example.com`;
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });

test.afterAll(async () => {
  await db.query('DELETE FROM organisation WHERE name = $1', [ORG]);
  await db.query('DELETE FROM "user" WHERE email = ANY($1)', [[ADMIN, MANAGER]]);
  await db.end();
});

test('a platform admin creates a building and its manager signs in', async ({ page, browser }) => {
  await signInAsPlatformAdmin(page, db, ADMIN);
  await expect(page).toHaveURL(/\/platform$/); // the start page for this role

  // Nothing from inside a building opens, by address or by API. Each lands on a page with a way back.
  for (const path of [
    '/overview',
    '/gate',
    '/log',
    '/people',
    '/companies',
    '/vehicles',
    '/vehicles/import',
    '/passes',
    '/requests',
    '/inbox',
    '/blocklist',
    '/devices',
    '/settings',
    '/sync',
  ]) {
    await page.goto(path);
    expect(new URL(page.url()).pathname, path).toBe('/account');
  }
  for (const path of ['/api/gate/board', '/api/gate/cache', '/api/gate/inside', '/log/export'])
    expect((await page.request.get(path)).status(), path).toBe(403);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('link', { name: 'Buildings' }).click();
  await page.waitForURL(/\/platform$/);

  // An address in use is refused and keeps what was typed.
  const create = page.getByRole('region', { name: 'Create a building' });
  await create.getByLabel('Organisation').fill(ORG);
  await create.getByLabel('Building', { exact: true }).fill('Pier House');
  await create.getByLabel("Manager's name").fill('Mina Rao');
  await create.getByLabel("Manager's email").fill(ADMIN);
  await create.getByRole('button', { name: 'Create building' }).click();
  await expect(create.getByRole('alert')).toContainText('cannot be invited');
  await expect(create.getByLabel('Organisation')).toHaveValue(ORG);

  await create.getByLabel("Manager's email").fill(MANAGER);
  await create.getByRole('button', { name: 'Create building' }).click();
  await expect(create.getByRole('status')).toContainText(MANAGER);
  const first = await create.locator('code').innerText();
  const row = page.locator('tr', { hasText: ORG });
  await expect(row).toContainText('Pier House'); // the list is already up to date
  await expect(row).toContainText('(invited)');

  // The link was lost: a second one replaces it.
  const invite = page.getByRole('region', { name: 'Invite another manager' });
  await invite.getByLabel('Building').selectOption({ label: `Pier House, ${ORG}` });
  await invite.getByLabel('Name').fill('Mina Rao');
  await invite.getByLabel('Email').fill(MANAGER);
  await invite.getByRole('button', { name: 'Make invitation link' }).click();
  await expect(invite.getByRole('status')).toContainText(MANAGER);
  const second = await invite.locator('code').innerText();
  expect(second).not.toBe(first);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over, `scrolls sideways at ${width}`).toBeLessThanOrEqual(0);
    for (const b of await page.locator('main button, main .in').all())
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.reload();
  await expect(page.locator('main code', { hasText: 'token=' })).toHaveCount(0); // shown once

  const ctx = await browser.newContext();
  const manager = await ctx.newPage();
  await setPassword(manager, new URL(second).pathname + new URL(second).search);
  await signIn(manager, db, MANAGER);
  await expect(manager).toHaveURL(/\/overview$/);
  await manager.goto('/platform');
  expect(new URL(manager.url()).pathname).toBe('/account');
  await ctx.close();
});

test('no demo role can open the platform page', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/);
  for (const role of ['Guard', 'Company admin', 'Building manager']) {
    const button = page.getByRole('button', { name: role, exact: true });
    if (await button.isEnabled()) {
      await button.click();
      await expect(button).toBeDisabled();
    }
    await page.goto('/platform');
    expect(new URL(page.url()).pathname, role).toBe('/account');
  }
});
