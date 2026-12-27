import { expect, test, type Page } from '@playwright/test';

/** AC-ALL-9: every console task can be done on a phone, including navigation and sign-out. */
const fits = async (page: Page, path: string) => {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
};

for (const width of [390, 320]) {
  test(`the console works at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/demo');
    await page.getByRole('button', { name: 'Start the demo' }).click();
    await page.waitForURL(/\/gate/, { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await fits(page, '/gate');
    // The demo bar leaves the screen to the app, and its buttons and links stay easy to hit.
    expect((await page.locator('.demobar').boundingBox())!.height).toBeLessThanOrEqual(100);
    for (const item of await page.locator('.demobar button, .demobar a').all())
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: 'Building manager' }).click();
    await page.waitForURL(/\/overview/);

    const menu = page.getByRole('button', { name: 'Menu' });
    const nav = page.getByRole('navigation', { name: 'Main' });
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    await page.waitForLoadState('networkidle');
    await expect(nav).toBeHidden();
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(signOut).toBeVisible();
    expect((await signOut.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(menu).toBeFocused();

    for (const [name, path] of [
      ['Overview', '/overview'],
      ['Gate log', '/log'],
      ['Requests', '/requests'],
      ['Companies', '/companies'],
      ['People', '/people'],
      ['Blocklist', '/blocklist'],
      ['Devices', '/devices'],
      ['Sync issues', '/sync'],
      ['Settings', '/settings'],
      ['Visitor passes', '/passes'],
      ['Vehicles', '/vehicles'],
      ['Inbox', '/inbox'],
      ['Account', '/account'],
    ] as const) {
      await menu.click();
      await nav.getByRole('link', { name, exact: true }).click();
      await page.waitForURL((u) => u.pathname === path);
      await page.waitForLoadState('networkidle');
      await expect(nav).toBeHidden();
      await fits(page, path);
    }

    // Records that are read take little room: the plate and the decision, then the rest in small text.
    for (const [path, tallest] of [
      ['/log', 90],
      ['/vehicles', 110],
    ] as const) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      for (const row of await page.locator('main tbody tr').all())
        expect((await row.boundingBox())!.height, path).toBeLessThanOrEqual(tallest);
      for (const b of await page.locator('main tbody .btn:visible').all())
        expect((await b.boundingBox())!.height, path).toBeGreaterThanOrEqual(44);
    }

    // the third column, hidden before, now shows with its heading
    await page.goto('/people');
    await expect(page.locator('td[data-label="Role"]').first()).toBeVisible();

    await menu.click();
    await signOut.click();
    await page.waitForURL(/\/login/);
  });
}
