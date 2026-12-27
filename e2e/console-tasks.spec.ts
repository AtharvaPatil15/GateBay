import { expect, test, type Page } from '@playwright/test';

/**
 * Console tasks a manager or company admin does from a form, each in a fresh private sandbox. The rules behind them
 * are tested without a browser; here it is what the person sees (docs/12: ALL-6, PPL-6, PPL-7, VEH-6, CO-4, CO-5,
 * BLK-3, OVR-4, SET-4, REQ-16, PASS-2).
 */
async function startDemo(page: Page, role?: 'Building manager' | 'Company admin') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  if (role) await become(page, role);
}
async function become(page: Page, role: 'Building manager' | 'Company admin' | 'Guard') {
  await page.getByRole('button', { name: role, exact: true }).click();
  await page.waitForURL(
    {
      'Building manager': /\/overview/,
      'Company admin': /\/(vehicles|inbox|requests|log|passes)/,
      Guard: /\/gate/,
    }[role],
  );
}
/** Opens a folded form unless it is open already. */
async function unfold(page: Page, name: string) {
  const summary = page.locator('details.add > summary', { hasText: name });
  if (!(await summary.evaluate((s) => (s.parentElement as HTMLDetailsElement).open)))
    await summary.click();
}
const randomPlate = (prefix: string) => prefix + String(Math.floor(1000 + Math.random() * 9000));
/** The console shows plates with spaces between the groups. */
const spaced = (plate: string) => new RegExp(plate.split('').join('\\s?'));
/** A day `n` days from now as India's calendar has it, which is the sandbox building's. */
const day = (n: number) =>
  new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('a refused form keeps what was typed and names the problem', async ({ page }) => {
  await startDemo(page, 'Building manager');

  await page.goto('/companies');
  const taken = await page.locator('tbody tr').first().locator('td').first().innerText();
  await unfold(page, 'Add a company');
  await page.locator('#name').fill(taken);
  await page.locator('#bayLimit').fill('7');
  await page.getByRole('button', { name: 'Add company' }).click();
  await expect(page.locator('.msg.err')).toHaveText('A company with that name already exists.');
  await expect(page.locator('#name')).toHaveValue(taken);
  await expect(page.locator('#bayLimit')).toHaveValue('7');

  await page.goto('/passes');
  await unfold(page, 'New pass');
  await page.locator('#p-name').fill('Typed Visitor');
  await page.locator('#p-starts').fill(`${day(-2)}T10:00`);
  await page.getByRole('button', { name: 'Create pass' }).click();
  await expect(page.locator('.msg.err')).toContainText('The start is in the past');
  await expect(page.locator('#p-name')).toHaveValue('Typed Visitor');
  await expect(page.locator('#p-starts')).toHaveValue(`${day(-2)}T10:00`);
});

test('people: no building manager on offer, and a company admin moves to another company', async ({
  page,
}) => {
  await startDemo(page, 'Building manager');
  await page.goto('/people');
  await unfold(page, 'Invite a person');
  await expect(page.locator('#role option')).toHaveText(['Guard', 'Company admin']);

  // nothing to change on a building manager, which is also the person's own row
  await expect(
    page.locator('tr', { hasText: 'Building manager' }).getByRole('link', { name: /^Change/ }),
  ).toHaveCount(0);

  const row = page.locator('tbody tr', { hasText: 'Company admin' }).first();
  const email = await row.locator('td').nth(1).innerText();
  const company = await row.locator('td').nth(3).innerText();
  await row.getByRole('link', { name: /^Change/ }).click();
  await expect(page.locator('#m-company')).toBeVisible();
  const options = await page.locator('#m-company option').allInnerTexts();
  const other = options.find((o) => o !== company && !o.startsWith('None'))!;
  await page.selectOption('#m-company', { label: other });
  await page.getByRole('button', { name: 'Save change' }).click();
  await expect(page.locator('.msg.ok')).toContainText('Changed.');
  await expect(page.locator('tbody tr', { hasText: email })).toContainText(other);

  // a company admin needs a company, and the form says so without losing the choice
  await page
    .locator('tbody tr', { hasText: email })
    .getByRole('link', { name: /^Change/ })
    .click();
  await page.selectOption('#m-company', '');
  await page.getByRole('button', { name: 'Save change' }).click();
  await expect(page.locator('.msg.err')).toHaveText('Choose a company.');
  await expect(page.locator('#m-role')).toHaveValue('company_admin');
});

test('vehicles, companies and the blocklist: edit, rename, and a removal that asks first', async ({
  page,
}) => {
  await startDemo(page, 'Building manager');

  await page.goto('/vehicles');
  const vehicle = page.locator('tbody tr').first();
  const plate = await vehicle.locator('td').first().innerText();
  await vehicle.getByRole('link', { name: /^Edit/ }).click();
  await page.locator('#e-owner').fill('Edited Owner');
  await page.selectOption('#e-type', { label: 'Two wheeler' });
  await page.locator('#e-until').fill('2031-05-06');
  await page.getByRole('button', { name: 'Save vehicle' }).click();
  await expect(page.locator('.msg.ok')).toHaveText('Saved.');
  const edited = page.locator('tbody tr', { hasText: plate });
  await expect(edited).toContainText('Edited Owner');
  await expect(edited).toContainText('Two wheeler');
  await expect(edited).toContainText('2031-05-06');

  await page.goto('/companies');
  await expect(page.locator('main')).toContainText(
    'A bay limit of 0 means every vehicle of that company counts as over the limit.',
  );
  await expect(page.locator('tbody .in')).toHaveCount(0); // plain rows, not a list of open forms
  await page
    .getByRole('link', { name: /^Edit / })
    .first()
    .click();
  const before = await page.locator('#e-name').inputValue();
  await page.locator('#e-name').fill('Renamed Company');
  await page.locator('#e-limit').fill('');
  // An emptied limit is stopped in the browser, and by the server when it gets there.
  await page.locator('#e-limit').evaluate((i) => i.removeAttribute('required'));
  await page.getByRole('button', { name: 'Save company' }).click();
  await expect(page.locator('.msg.err')).toContainText('The bay limit is a whole number');
  await expect(page.getByRole('heading', { name: `Edit ${before}` })).toBeVisible();
  await expect(page.locator('#e-name')).toHaveValue('Renamed Company');
  await page.locator('#e-limit').fill('7');
  await page.getByRole('button', { name: 'Save company' }).click();
  await expect(page.locator('.msg.ok')).toHaveText('Saved.');
  await expect(page.locator('tbody tr', { hasText: 'Renamed Company' })).toContainText('7');

  await page.goto('/blocklist');
  await unfold(page, 'Add a plate');
  const blocked = randomPlate('MH05BL');
  await page.locator('#b-plate').fill(blocked);
  await page.getByRole('button', { name: 'Block', exact: true }).click();
  const entry = page.locator('tbody tr', { hasText: spaced(blocked) });
  await expect(entry).toBeVisible();
  const confirm = entry.getByRole('button', { name: /^Confirm removing/ });
  await expect(confirm).toBeHidden();
  await entry.locator('summary').click();
  await expect(entry).toBeVisible(); // the first press only asks
  await confirm.click();
  await expect(page.locator('.msg.ok')).toHaveText('Removed.');
  await expect(entry).toHaveCount(0);
});

test('disabling, deactivating and revoking ask first', async ({ page }) => {
  await startDemo(page, 'Building manager');
  for (const [path, label, gone] of [
    ['/vehicles', 'Deactivate', false],
    ['/people', 'Disable', true],
    ['/passes', 'Revoke', true],
    ['/devices', 'Revoke', true],
  ] as const) {
    await page.goto(path);
    const row = page
      .locator('tbody tr')
      .filter({ has: page.locator('summary', { hasText: label }) })
      .first();
    const name = (await row.locator('td').first().innerText()).split('\n')[0]!;
    const mine = page.locator('tbody tr', { hasText: name }).first();
    const confirm = mine.getByRole('button', { name: /^Confirm / });
    await expect(confirm).toBeHidden();
    await mine.locator('summary').click();
    await expect(page.locator('.msg'), `${path}: the first press only asks`).toHaveCount(0);
    await confirm.click();
    await expect(page.locator('.msg.ok')).toBeVisible();
    // a vehicle leaves the list; the others stay, without the button
    if (gone) await expect(mine.locator('summary')).toHaveCount(0);
    else await expect(page.locator('tbody tr', { hasText: name })).toHaveCount(0);
  }
});

test('the gate log is filtered by plate, from the overview too, and the file follows', async ({
  page,
}) => {
  await startDemo(page, 'Building manager');
  const late = page.locator('.attn tr', { hasText: 'Overstay' }).first();
  const plate = (await late.locator('td').nth(1).innerText()).trim();
  await late.getByRole('link', { name: 'View log' }).click();
  await page.waitForURL(/\/log\?plate=/);
  const field = page.getByLabel('Plate', { exact: true });
  await expect(field).toHaveValue(plate.replace(/\s/g, ''));
  const plates = page.locator('tbody td.first');
  await expect(plates.first()).toContainText(plate);
  expect(new Set(await plates.allInnerTexts()).size).toBe(1);

  await field.fill(plate.toLowerCase());
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(plates.first()).toContainText(plate);
  const href = (await page.getByRole('link', { name: 'Download CSV' }).getAttribute('href'))!;
  const csv = await (await page.request.get(href)).text();
  const rows = csv.trim().split('\r\n').slice(1);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(r).toContain(plate.replace(/\s/g, ''));
    expect(r).toContain('+05:30,'); // building time, as on the screen
  }

  // A refused car on the blocklist belongs to no company, and is not called a visitor.
  await page.goto('/log?result=DENIED');
  const denied = page.locator('tbody tr', { hasText: 'On the blocklist' }).first();
  await expect(denied.locator('td').nth(3)).toHaveText('\u2014');
});

test('visitor passes are searched, and an old one can be found and revoked', async ({ page }) => {
  await startDemo(page, 'Company admin');
  await page.goto('/passes');
  await unfold(page, 'New pass');
  await page.locator('#p-name').fill('Findable Visitor');
  await page.getByRole('button', { name: 'Create pass' }).click();
  await expect(page.locator('section[aria-label="Pass details"]')).toBeVisible();
  await page.getByLabel('Search by visitor or plate').fill('findable');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.locator('tbody summary').click();
  await page.getByRole('button', { name: /^Confirm revoking/ }).click();
  await expect(page.locator('.msg.ok')).toHaveText('Revoked.');
  await expect(page).toHaveURL(/q=findable/); // back in the same list
  await expect(page.locator('tbody tr')).toContainText('Revoked');
});

test('a waiting request is on the overview with a way to answer, and its messages can be looked up', async ({
  page,
}) => {
  await startDemo(page);
  const plate = randomPlate('MH06OV');
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.selectOption('#ask-company', { index: 1 });
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.locator('.gresult .gh')).toContainText('Waiting');
  await become(page, 'Building manager');
  const item = page
    .locator('section[aria-labelledby="h-att"] tr')
    .filter({ hasText: spaced(plate) });
  await expect(item).toContainText('Waiting for an answer');
  await item.getByRole('link', { name: 'Answer' }).click();
  await page.waitForURL(/\/requests/);

  const row = page.locator('tr', { hasText: spaced(plate) });
  await row.getByRole('link', { name: /messages for/ }).click();
  const messages = page.locator('section[aria-label="Messages about a request"]');
  await expect(messages.locator('tbody tr').first()).toBeVisible();
  await expect(messages).toContainText('Inbox');
  await expect(messages).toContainText('Email');
  await expect(messages).not.toContainText('/r/');
});

test('a pass that starts later and lasts days: list, visitor page and guard check agree', async ({
  page,
}) => {
  await startDemo(page, 'Building manager');
  await page.goto('/settings');
  await page.locator('#s-pass-hours').fill('9');
  await page.locator('#s-photos').fill('91');
  await page.locator('#s-photos').evaluate((i) => i.removeAttribute('max')); // past the browser's own check
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.msg.err')).toContainText('from 1 to 90');
  await expect(page.locator('#s-pass-hours')).toHaveValue('9');
  await page.locator('#s-photos').fill('20');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.msg.ok')).toHaveText('Saved.');

  await become(page, 'Company admin');
  await page.goto('/passes');
  await unfold(page, 'New pass');
  await expect(page.locator('#p-hours')).toHaveValue('9');
  await page.locator('#p-name').fill('Later Visitor');
  await page.locator('#p-starts').fill(`${day(2)}T09:00`);
  await page.locator('#p-ends').fill(`${day(5)}T18:00`);
  await page.getByRole('button', { name: 'Create pass' }).click();
  const details = page.locator('section[aria-label="Pass details"]');
  const window = `${day(2)} 09:00 to ${day(5)} 18:00`;
  await expect(details).toContainText(window);
  const code = /Code\s*(\d{6})/.exec(await details.innerText())![1]!;
  const row = page.locator('tbody tr', { hasText: 'Later Visitor' });
  await expect(row).toContainText('Starts later');
  await expect(row).toContainText(window);

  const link = new URL((await details.getByRole('link').getAttribute('href'))!);
  await page.goto(link.pathname);
  await expect(page.locator('[role=status]')).toContainText('Not valid yet');
  await expect(page.getByText(code)).toHaveCount(0);
  await expect(page.locator('main, body').first()).toContainText('Asia/Kolkata');

  await page.goto('/passes');
  await become(page, 'Guard');
  await page.fill('#gate-plate', randomPlate('MH07PW'));
  await page.fill('#pass-code', code);
  await page.getByRole('button', { name: 'Check pass' }).click();
  await expect(page.locator('.gresult .gh')).toHaveText('Not allowed in yet');
  await expect(page.locator('.gresult')).toContainText('The visitor pass is not valid yet');
});

test('the new forms fit a 320 px phone', async ({ page }) => {
  await startDemo(page, 'Building manager');
  await page.goto('/people');
  const change = (await page
    .getByRole('link', { name: /^Change/ })
    .first()
    .getAttribute('href'))!;
  await page.goto('/requests');
  const messages = (await page
    .getByRole('link', { name: /messages for/ })
    .first()
    .getAttribute('href'))!;
  await page.setViewportSize({ width: 320, height: 800 });
  for (const path of [change, messages, '/settings', '/passes', '/log']) {
    await page.goto(path);
    if (path === '/passes') await unfold(page, 'New pass');
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
  }
  await page.goto(change);
  for (const control of await page
    .locator(
      'section[aria-label="Change a person"] .in, section[aria-label="Change a person"] button',
    )
    .all())
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
