import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { signInAsPlatformAdmin } from './platform-admin';

/**
 * Stage 6 accessibility pass: axe-core on every main screen in each demo role, WCAG 2.1 A and AA rules.
 * Serious and critical findings fail the test; the list is printed so a failure says exactly what to fix.
 */
async function scan(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  // A redirect to the login page would pass the scan for the wrong reason.
  expect(new URL(page.url()).pathname).toBe(path);
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const bad = [
    ...r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    // A name on an element that cannot have one: axe only asks for a look at it, but screen readers ignore the name.
    ...r.incomplete.filter((v) => v.id === 'aria-prohibited-attr'),
  ];
  const lines = bad.map(
    (v) =>
      `${path} ${v.id} (${v.impact}): ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' | ')}`,
  );
  return lines;
}

test('screens have no serious accessibility violations in any role', async ({ page }) => {
  test.setTimeout(240_000);
  const found: string[] = [];
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/);
  found.push(...(await scan(page, '/gate')));
  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/(vehicles|inbox|requests)/);
  for (const p of ['/vehicles', '/inbox', '/passes', '/requests', '/log', '/account'])
    found.push(...(await scan(page, p)));
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  const manager = [
    '/overview',
    '/companies',
    '/people',
    '/devices',
    '/settings',
    '/blocklist',
    '/log',
    '/sync',
    '/requests',
    '/demo/outbox',
    '/demo/tour',
  ];
  for (const p of manager) found.push(...(await scan(page, p)));
  expect(found, found.join('\n')).toEqual([]);
});

test('public pages are accessible', async ({ page }) => {
  const found: string[] = [];
  for (const p of ['/login', '/demo']) found.push(...(await scan(page, p)));
  expect(found, found.join('\n')).toEqual([]);
});

/** The pages behind the links that people outside the building receive, taken from the demo's own messages. */
test('the approval and visitor pass pages are accessible', async ({ page, browser }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  const plate = 'MH01AY' + String(Math.floor(1000 + Math.random() * 9000));
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.selectOption('#ask-company', { index: 1 });
  await page.selectOption('#ask-purpose', 'Delivery');
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.getByText(/waiting/i).first()).toBeVisible();

  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/requests/);
  await page.goto('/passes');
  const name = page.locator('#p-name');
  if (!(await name.isVisible())) await page.locator('summary', { hasText: 'New pass' }).click();
  await name.fill('Test Visitor');
  await page.fill('#p-email', 'visitor@example.com');
  await page.getByRole('button', { name: 'Create pass' }).click();
  await expect(page.locator('section[aria-label="Pass details"]')).toBeVisible();

  await page.goto('/demo/outbox');
  const text = await page.locator('pre').allInnerTexts();
  const link = (kind: 'r' | 'p') =>
    text.map((t) => new RegExp(`/${kind}/[\\w-]+`).exec(t)?.[0]).find(Boolean)!;
  const [request, pass] = [link('r'), link('p')];
  expect(request, 'a request link in the outbox').toBeTruthy();
  expect(pass, 'a pass link in the outbox').toBeTruthy();

  // Opened as the people who get them: no session.
  const ctx = await browser.newContext();
  const visitor = await ctx.newPage();
  const found: string[] = [];
  found.push(...(await scan(visitor, pass)));
  await expect(visitor.getByRole('img', { name: 'QR' })).toBeVisible();
  found.push(...(await scan(visitor, request)));
  await visitor.getByRole('button', { name: 'Approve' }).click();
  await expect(visitor.locator('.msg.ok')).toBeVisible();
  found.push(...(await scan(visitor, request))); // the used link
  await visitor.goto(`${pass}?lang=hi`);
  await expect(visitor.locator('.gate')).toHaveAttribute('lang', 'hi');
  found.push(...(await scan(visitor, '/r/unknown')), ...(await scan(visitor, '/p/unknown')));
  await ctx.close();
  expect(found, found.join('\n')).toEqual([]);
});

test('the platform page is accessible', async ({ page }) => {
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 1 });
  const email = `ops.a11y.${Date.now().toString(36)}@example.com`;
  try {
    await signInAsPlatformAdmin(page, db, email);
    const found = await scan(page, '/platform');
    await page.setViewportSize({ width: 1440, height: 900 });
    found.push(...(await scan(page, '/platform')));
    expect(found, found.join('\n')).toEqual([]);
  } finally {
    await db.query('DELETE FROM "user" WHERE email = $1', [email]);
    await db.end();
  }
});
