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
  fetch('http://127.0.0.1:8090/health').then(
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
    await expect(page.locator('.gmsg.ok')).toContainText('Type the plate', { timeout: 30_000 });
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
