import { expect, test } from '@playwright/test';

/**
 * Stage 5: a visitor starts a private sandbox and completes the unknown-car scenario alone: start, guard checks a
 * car nobody knows, asks the company, the company approves from the link in the outbox, the guard lets the car in.
 * Plates are typed (the photo path has its own test), so this runs without the reader service.
 */
test('a new visitor gets a sandbox and completes the unknown-car scenario', async ({
  page,
  browser,
}) => {
  const t0 = Date.now();
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Guard', exact: true })).toBeDisabled(); // you are the guard

  // A car the building knows.
  await page.fill('#gate-plate', 'KA47K7489');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Clear' }).click();

  // A car it does not know: ask the company.
  const plate = 'MH01ZZ' + String(Math.floor(1000 + Math.random() * 9000));
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Not allowed in yet');
  // No company is chosen for the guard: the request cannot go to the first of the list by accident.
  await expect(page.locator('#ask-company')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Ask the company' })).toBeDisabled();
  await page.selectOption('#ask-company', { index: 1 });
  await page.selectOption('#ask-purpose', 'Delivery');
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.getByText(/waiting|Waiting/).first()).toBeVisible();

  // The message lands in the outbox, not in anyone's mailbox.
  await page.goto('/demo/outbox');
  const email = page.locator('pre').filter({ hasText: 'approve or decline' }).first();
  await expect(email).toContainText(plate);
  const link = (await email.innerText())
    .match(/https?:\/\/\S+\/r\/\S+/)![0]
    .replace('localhost', '127.0.0.1');

  // The company answers from the link, in a fresh browser with no session.
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await p2.goto(link);
  await expect(p2.getByRole('button', { name: 'Approve' })).toBeVisible();
  await p2.getByRole('button', { name: 'Approve' }).click();
  // The answer itself, not just the word: leaving before it is recorded would cancel it.
  await p2.waitForURL(/done=approved/);
  await expect(p2.getByText('Approved. The guard can let the vehicle in')).toBeVisible();
  await other.close();

  // Back at the gate the car is allowed, and one entry is recorded.
  await page.goto('/gate');
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Let in' }).click();
  await expect(page.getByText('Inside now')).toBeVisible();

  // The other two roles open without errors.
  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/(vehicles|inbox|requests)/);
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await expect(page.getByRole('heading', { name: /Overview|Tower/ }).first()).toBeVisible();
  expect(Date.now() - t0).toBeLessThan(120_000);
});

/** The three steps the start page promises, word for word, for a company that is not the first in the list. */
test('the start page steps work: ask a company, become its admin, approve, let the car in', async ({
  page,
}) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });

  // The building is in use before the visitor does anything.
  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await expect(page.getByText(/Overstay/).first()).toBeVisible();
  await expect(page.getByText(/Waiting for an answer/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Guard', exact: true }).click();
  await page.waitForURL(/\/gate/);

  const plate = 'MH01ZZ' + String(Math.floor(1000 + Math.random() * 9000));
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Not allowed in yet');
  const company = page.locator('#ask-company');
  const names = (await company.locator('option:not([value=""])').allInnerTexts()).map((t) =>
    t.trim(),
  );
  expect(names.length).toBeGreaterThan(2);
  const asked = names.at(-1)!;
  await company.selectOption({ label: asked });
  await page.selectOption('#ask-purpose', 'Meeting');
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.getByText(/waiting/i).first()).toBeVisible();

  await page.getByRole('button', { name: 'Company admin' }).click();
  await page.waitForURL(/\/(vehicles|inbox|requests)/);
  await page.goto('/requests');
  // The screens show a plate in groups: MH 01 ZZ 1234.
  const card = page
    .getByRole('region', { name: 'Waiting for an answer' })
    .getByRole('row')
    .filter({ hasText: `MH 01 ZZ ${plate.slice(6)}` });
  await expect(card).toContainText(asked);
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveCount(0);

  await page.getByRole('button', { name: 'Guard', exact: true }).click();
  await page.waitForURL(/\/gate/);
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Allowed');
  await page.getByRole('button', { name: 'Let in' }).click();
  await expect(page.getByText('Inside now')).toBeVisible();
});

test('demo pages are closed to people who are not in a sandbox', async ({ page }) => {
  await page.goto('/demo/outbox');
  await expect(page).toHaveURL(/\/login/);
  const r = await page.request.post('/api/demo/sandboxes', {
    data: { challenge: 'x', nonce: 'y' },
    headers: { origin: 'http://evil.example' },
  });
  expect(r.status()).toBe(403);
});
