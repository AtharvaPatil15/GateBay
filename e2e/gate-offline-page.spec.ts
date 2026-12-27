import { readFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';

/**
 * The guard page opens with no network and on a weak signal, also straight after signing in, and the phone does not
 * collect the files of every version it has ever seen (bug hunt R3 and R4).
 */
const txt = readFileSync('.local/credentials.txt', 'utf8');
const guard = txt
  .split('\n')
  .find((l) => l.startsWith('guard'))!
  .trim()
  .split(/\s+/);
const deviceKey = txt.match(/Guard device key.*?:\s*(\S+)/)![1]!;

/** The network between the phone and the server. `page.route` cannot stand in for it: it does not see a service worker. */
let link: Server;
let weak = false;
let origin = '';
test.beforeAll(async ({ baseURL }) => {
  const site = new URL(baseURL!);
  link = createServer((req, res) => {
    if (weak) return; // connected, and never answered
    const up = request(
      {
        host: site.hostname,
        port: site.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode!, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((ok) => link.listen(0, '127.0.0.1', ok));
  origin = `http://127.0.0.1:${(link.address() as AddressInfo).port}`;
});
test.beforeEach(() => {
  weak = false;
});
test.afterAll(() => {
  link.closeAllConnections();
  link.close();
});

async function signIn(page: Page) {
  await page.goto(`${origin}/login`);
  await page.fill('#email', guard[1]!);
  await page.fill('#password', guard[2]!);
  await page.locator('summary').click();
  await page.fill('#deviceKey', deviceKey);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
}
const keptFiles = (page: Page) =>
  page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys())
      for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
const isKept = (page: Page) =>
  expect
    .poll(async () => (await keptFiles(page)).includes('/gate'), { timeout: 15_000 })
    .toBe(true);

test('straight after signing in, the page opens again with no network', async ({ page }) => {
  await signIn(page);
  await isKept(page);
  await page.goto('about:blank');
  await page.context().setOffline(true);
  await page.goto(`${origin}/gate`);
  await expect(page.locator('.gbanner').first()).toContainText('No connection');
  // It is alive, not only drawn: an unknown plate gets the offline answer.
  await page.fill('#gate-plate', 'MH99ZZ9999');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult')).toContainText('you decide');
});

test('on a signal too weak to answer, the kept page opens within seconds', async ({ page }) => {
  await signIn(page);
  await isKept(page);
  await page.goto('about:blank');
  weak = true;
  const from = Date.now();
  await page.goto(`${origin}/gate`, { waitUntil: 'commit' });
  await expect(page.locator('#gate-plate')).toBeVisible();
  const took = Date.now() - from;
  expect(took).toBeGreaterThan(3000); // the server had its chance first
  expect(took).toBeLessThan(10_000);
});

test('files of older versions are removed, those in use stay', async ({ page }) => {
  await signIn(page);
  await isKept(page);
  const old = '/_next/static/chunks/of-an-older-version.js';
  await page.evaluate(async (path) => {
    await (await caches.open('gatebay-gate-v1')).put('/gate', new Response('old'));
    const [name] = (await caches.keys()).filter((k) => k !== 'gatebay-gate-v1');
    await (await caches.open(name!)).put(path, new Response('old'));
  }, old);
  await page.goto(`${origin}/gate`);
  await expect.poll(async () => (await keptFiles(page)).includes(old)).toBe(false);
  const files = await keptFiles(page);
  expect(files.filter((f) => f.endsWith('.js')).length).toBeGreaterThan(3);
  expect(files.some((f) => f.endsWith('.css'))).toBe(true);
});
