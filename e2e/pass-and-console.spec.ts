import { expect, test, type Page } from '@playwright/test';

/**
 * Known issue 30: the two paths the scripted demo does not drive. A company admin makes a visitor pass and the guard
 * lets the visitor in with its six-digit code; and a building manager answers a request from the console instead of
 * from the emailed link. Both start from a fresh private sandbox and use no reader service.
 */
async function startDemo(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
}

const randomPlate = (prefix: string) => prefix + String(Math.floor(1000 + Math.random() * 9000));

test('a company admin makes a visitor pass and the guard lets the visitor in with the code', async ({
  page,
}) => {
  await startDemo(page);
  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/(vehicles|inbox|requests|log|passes)/);
  await page.goto('/passes');
  // The form is folded away when the company already has passes, as in a fresh demo.
  const name = page.locator('#p-name');
  if (!(await name.isVisible())) await page.locator('summary', { hasText: 'New pass' }).click();
  await name.fill('Test Visitor');
  await page.getByRole('button', { name: 'Create pass' }).click();
  const code = (
    await page.locator('section[aria-label="Pass details"] .mono').first().innerText()
  ).trim();
  expect(code).toMatch(/^\d{6}$/);

  await page.getByRole('button', { name: 'Guard', exact: true }).click();
  await page.waitForURL(/\/gate/);
  const plate = randomPlate('MH02PS');
  await page.fill('#gate-plate', plate);
  await page.fill('#pass-code', code);
  await page.getByRole('button', { name: 'Check pass' }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
  await expect(page.locator('.gresult')).toContainText('Visitor pass');
  await page.getByRole('button', { name: 'Let in' }).click();
  await expect(page.getByText('Inside now')).toBeVisible();

  // a pass with one entry cannot be used again (wait for the screen to finish clearing after the entry first)
  await expect(page.locator('.gmsg.ok')).toBeVisible();
  await expect(page.locator('#gate-plate')).toHaveValue('');
  await page.fill('#gate-plate', randomPlate('MH02PT'));
  await page.fill('#pass-code', code);
  await page.getByRole('button', { name: 'Check pass' }).click();
  await expect(page.locator('.gresult .gh')).toHaveCount(0); // no result card: the pass is not accepted again
  await expect(page.locator('.gmsg.err')).toContainText('No active pass with that code');
});

test('a building manager answers a request from the console and the car is let in', async ({
  page,
}) => {
  await startDemo(page);
  const plate = randomPlate('MH01CN');
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Not allowed in yet');
  await page.selectOption('#ask-company', { index: 1 });
  await page.selectOption('#ask-purpose', 'Delivery');
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.getByText(/waiting|Waiting/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await page.goto('/requests');
  // the console shows plates with spaces between the groups
  const row = page.locator('tr', { hasText: new RegExp(plate.split('').join('\\s?')) });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toContainText('Approved');

  await page.goto('/gate');
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Let in' }).click();
  await expect(page.getByText('Inside now')).toBeVisible();
});

test('requests from the gate appear by themselves on an open page', async ({ page, context }) => {
  await startDemo(page);
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await page.goto('/requests');
  await expect(page.locator('.livenote')).toHaveText('Live');
  const plate = randomPlate('MH01LV');
  const row = page.locator('tr', { hasText: new RegExp(plate.split('').join('\\s?')) });
  await expect(row).toHaveCount(0);

  // A manager may use the gate screen too: the same person asks from a second tab.
  const gate = await context.newPage();
  await gate.goto('/gate');
  await gate.fill('#gate-plate', plate);
  await gate.getByRole('button', { name: 'Check', exact: true }).click();
  await gate.selectOption('#ask-company', { index: 1 });
  await gate.getByRole('button', { name: 'Ask the company' }).click();
  await expect(gate.locator('.gresult .gh')).toContainText('Waiting');
  await gate.close();

  await expect(row).toBeVisible({ timeout: 25_000 });
  await expect(row.getByRole('button', { name: 'Approve' })).toBeVisible();
});
