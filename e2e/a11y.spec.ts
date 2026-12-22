import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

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
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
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
