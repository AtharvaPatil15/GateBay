import { expect, test } from '@playwright/test';

// Guards the layout rules that drifted once: one demo strip on every screen, grouped navigation, plate hint.
test('the demo strip, the navigation groups and the plate hint are the same everywhere', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });

  // plate hint: a made-up plate is flagged softly, a normal one is not
  const hint = page.locator('#gate-plate-hint');
  const field = page.locator('#gate-plate');
  // typing a correct plate letter by letter never shows the hint on the way
  await field.pressSequentially('MH12AB1234');
  await expect(hint).toBeEmpty();
  await field.fill('');
  // a made-up plate is flagged once the field is left
  await field.pressSequentially('AERGSRG');
  await expect(hint).toBeEmpty();
  await field.blur();
  await expect(hint).toContainText('does not look like an Indian plate');
  await field.focus();
  await expect(hint).toBeEmpty();

  // the demo strip spans the full width, directly under the notice, on the gate screen...
  const strip = async () => {
    const box = await page.locator('.demobar').boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBe(1440);
    expect(Math.round(box?.y ?? 0)).toBe(28);
  };
  await strip();

  // ...and on the signed-in screens, where the sidebar starts below it
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await strip();
  const rail = await page.locator('.rail').boundingBox();
  expect(Math.round(rail?.y ?? 0)).toBeGreaterThanOrEqual(73);
  await expect(page.locator('nav .sep')).toHaveCount(2);

  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/log|\/vehicles|\/requests|\/inbox|\/passes/);
  await strip();
  await expect(page.locator('nav .sep')).toHaveCount(1);
});
