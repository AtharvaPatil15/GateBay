import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 4: a guard reads a plate from a photo. The reader only suggests; the guard checks and edits the text, and
 * only then does the decision run. The test uses one of the committed synthetic demo photos and needs the reader
 * service (`npm run reader`); without it, the test checks that the guard is told to type the plate instead.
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
const samples = JSON.parse(readFileSync('apps/web/public/demo-plates/labels.json', 'utf8')) as {
  file: string;
  text: string;
}[];

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', creds.email);
  await page.fill('#password', creds.password);
  await page.locator('summary').click();
  await page.fill('#deviceKey', creds.key);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
}

const readerUp = async () =>
  fetch(`${process.env.READER_URL ?? 'http://127.0.0.1:8090'}/health`).then(
    (r) => r.ok,
    () => false,
  );

test('a photo fills the plate box, and nothing is decided until the guard presses Check', async ({
  page,
}) => {
  const up = await readerUp();
  await signIn(page);
  await page.setInputFiles('input[type=file]', `apps/web/public/demo-plates/${samples[0]!.file}`);
  if (up) {
    await expect(page.locator('.gmsg.ok')).toContainText('sure', { timeout: 30_000 });
    await expect(page.locator('#gate-plate')).not.toHaveValue('');
  } else {
    await expect(page.locator('.gmsg.info')).toContainText('Type the plate', { timeout: 30_000 });
  }
  // Read, not yet decided.
  await expect(page.locator('.gresult')).toHaveCount(0);

  // The guard types or fixes the plate, then checks.
  await page.fill('#gate-plate', samples[0]!.text);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult')).toBeVisible();
});

test('a file that is not a picture is refused with a plain message', async ({ page }) => {
  await signIn(page);
  await page.setInputFiles('input[type=file]', {
    name: 'plate.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('this is text, not a photo'),
  });
  await expect(page.locator('.gmsg.err')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#gate-plate')).toHaveValue('');
});

/** Known issue 37: the photo stays with the entry it led to, online and offline, and only the manager can open it. */
test('the manager opens the photo of an entry from the gate log', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  const pick = async (n: number) => {
    await page.locator('details.samples').evaluate((d: HTMLDetailsElement) => (d.open = true));
    const read = page.waitForResponse('**/api/plates/read');
    await page.getByRole('button', { name: `Sample photo ${n}`, exact: true }).click();
    await (await read).finished();
    // The Check button waits for the photo.
    await expect(page.getByRole('button', { name: 'Check', exact: true })).toBeEnabled();
  };
  const letIn = async () => {
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await page.getByRole('button', { name: 'Let in' }).click();
    await expect(page.locator('#gate-plate')).toHaveValue('');
  };

  // Typed over what the reader said, so the test needs no reader. The demo building knows sample 1.
  await pick(1);
  await page.fill('#gate-plate', samples[0]!.text);
  await letIn();

  // A second car, checked and let in with no network, sent when it is back.
  await pick(2);
  await context.setOffline(true);
  await page.fill('#gate-plate', 'MH01PH4321');
  await letIn();
  await expect(page.locator('.gbanner.warn')).toBeVisible();
  await context.setOffline(false);
  await expect(page.locator('.gbanner.warn')).toHaveCount(0, { timeout: 30_000 });

  await page.getByRole('button', { name: 'Building manager' }).click();
  await page.waitForURL(/\/overview/);
  await expect(async () => {
    await page.goto('/log');
    await expect(page.getByRole('link', { name: 'Photo of MH 01 PH 4321' })).toBeVisible();
  }).toPass({ timeout: 15_000 }); // the link is made just after the entry is answered
  await page.getByRole('link', { name: 'Photo of KA 47 K 7489' }).first().click();
  await page.waitForURL(/\/log\/photo\//);
  const img = page.locator('img.gphoto');
  await expect
    .poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth))
    .toBeGreaterThan(100);
  await expect(page.locator('dl.kv')).toContainText('KA 47 K 7489');
  expect(await page.content()).not.toMatch(/\.bin/);

  const src = (await img.getAttribute('src'))!;
  // Asked from inside the page, so the session cookie goes along as it would for the picture.
  const ask = () =>
    page.evaluate(async (u) => {
      const r = await fetch(u);
      const h = (n: string) => r.headers.get(n);
      return [r.status, h('content-type'), h('cache-control'), h('x-content-type-options')];
    }, src);
  expect(await ask()).toEqual([200, 'image/jpeg', 'no-store', 'nosniff']);

  // The guard and the company admin of the same building are refused.
  for (const role of ['Guard', 'Company admin']) {
    await page.getByRole('button', { name: role, exact: true }).click();
    await page.waitForURL(role === 'Guard' ? /\/gate/ : /\/(vehicles|inbox|requests|log|passes)/);
    expect((await ask())[0]).toBe(403);
  }
  // So is anyone who is not signed in.
  await context.clearCookies();
  expect((await ask())[0]).toBe(401);
});
