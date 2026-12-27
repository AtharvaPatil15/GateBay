import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { signedCall } from './phone-key';

/**
 * Stage 6: the manual attack list from doc 05 section 5, run against the real app as a visitor with a sandbox:
 * approval link reuse, a guard on manager pages, one sandbox reading another's messages, bad uploads, missing
 * CSRF and origin checks, headers, and error answers that must not leak internals.
 */
const BASE = process.env.SEC_BASE ?? 'http://127.0.0.1:3000';

async function sandbox(browser: Browser) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  // The visitor is a guard on a gate phone, so the calls below are signed with the key this page registers.
  const registered = page.waitForResponse((r) => r.url().endsWith('/api/gate/key') && r.ok());
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Start the demo' }).click();
  await page.waitForURL(/\/gate/, { timeout: 30_000 });
  const csrf = (await page.locator('input[name=csrf]').first().getAttribute('value'))!;
  await registered;
  const board = await (await signedCall(page, csrf, 'GET', '/api/gate/board')).json();
  /** A signed POST; `headers` change or add to the usual ones. */
  const post = (
    path: string,
    body: object | string | Buffer,
    headers: Record<string, string> = {},
  ) => signedCall(page, csrf, 'POST', path, body, { origin: BASE, ...headers });
  return {
    ctx,
    page,
    csrf,
    post,
    gateId: board.gates[0].id as string,
    companyId: board.companies[0].id as string,
  };
}
const json = { 'content-type': 'application/json' };

async function askForUnknownCar(s: Awaited<ReturnType<typeof sandbox>>, plate: string) {
  const r = await s.post('/api/requests', { plate, companyId: s.companyId, purpose: 'Meeting' });
  expect(r.ok()).toBe(true);
}
async function linkFor(page: Page, plate: string): Promise<string> {
  await page.goto('/demo/outbox');
  const email = page
    .locator('pre')
    .filter({ hasText: 'approve or decline' })
    .filter({ hasText: plate })
    .first();
  return (await email.innerText())
    .match(/https?:\/\/\S+\/r\/\S+/)![0]
    .replace('localhost', '127.0.0.1');
}

test('an approval link works once; reuse and a second answer change nothing', async ({
  browser,
}) => {
  const s = await sandbox(browser);
  const plate = 'MH01AA' + Math.floor(1000 + Math.random() * 9000);
  await askForUnknownCar(s, plate);
  const link = await linkFor(s.page, plate);
  const anon = await browser.newContext();
  const p = await anon.newPage();
  await p.goto(link);
  await p.getByRole('button', { name: 'Approve' }).click();
  // The answer itself, not just the word: leaving before it is recorded would cancel it.
  await p.waitForURL(/done=approved/);
  await expect(p.getByText('Approved. The guard can let the vehicle in')).toBeVisible();
  // The same link again: no buttons, and a decline cannot undo the approval.
  await p.goto(link);
  await expect(p.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(p.getByRole('button', { name: 'Decline' })).toHaveCount(0);
  // A decline after the approval is refused by the service with request_closed (apps/web/test/requests.test.ts);
  // here the visible half is checked: a used link offers no way to answer again.
  await anon.close();
  await s.ctx.close();
});

test('a guard cannot open manager pages, and a link with a changed token is refused', async ({
  browser,
}) => {
  const s = await sandbox(browser);
  for (const path of [
    '/overview',
    '/people',
    '/devices',
    '/settings',
    '/companies',
    '/blocklist',
  ]) {
    await s.page.goto(path);
    expect(new URL(s.page.url()).pathname, path).toBe('/account');
  }
  const anon = await browser.newContext({ baseURL: BASE });
  const p = await anon.newPage();
  const res = await p.goto('/r/' + 'A'.repeat(43));
  expect(res!.status()).toBeLessThan(500);
  await expect(p.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await anon.close();
  await s.ctx.close();
});

test('one sandbox cannot see another sandbox’s messages or requests', async ({ browser }) => {
  const a = await sandbox(browser);
  const b = await sandbox(browser);
  const plate = 'MH02BB' + Math.floor(1000 + Math.random() * 9000);
  await askForUnknownCar(a, plate);
  await b.page.goto('/demo/outbox');
  await expect(b.page.locator('main, body')).not.toContainText(plate);
  // B acts with its own valid token but names A's company: the database refuses, and nothing lands in A's outbox.
  const own = await b.post('/api/requests', {
    plate: 'MH02ZZ0002',
    companyId: a.companyId,
    purpose: 'Meeting',
  });
  expect(own.ok()).toBe(false);
  expect([400, 403, 404]).toContain(own.status());
  await a.page.goto('/demo/outbox');
  await expect(a.page.locator('body')).not.toContainText('MH02ZZ0002');
  // And A's token is useless in B's session.
  const r = await b.post(
    '/api/requests',
    { plate: 'MH02ZZ0003', companyId: b.companyId },
    { 'x-csrf': a.csrf },
  );
  expect(r.status()).toBe(403);
  await a.ctx.close();
  await b.ctx.close();
});

test('uploads: wrong type, too large, and anything but the sample photos are refused', async ({
  browser,
}) => {
  const s = await sandbox(browser);
  const upload = (body: string | Buffer, type = 'image/jpeg') =>
    s.post('/api/plates/read', body, { 'content-type': type });
  const text = await upload('hello', 'text/plain');
  expect(text.status()).toBe(415);
  const big = await upload(Buffer.alloc(3 * 1024 * 1024 + 10, 1));
  expect(big.status()).toBe(413);
  const notSample = await upload(Buffer.from('/9j/4AAQSkZJRg==', 'base64'));
  expect(notSample.status()).toBe(403);
  expect((await notSample.json()).error.code).toBe('demo_samples_only');
  const sample = await upload(readFileSync('apps/web/public/demo-plates/sample-01.jpg'));
  expect(sample.ok()).toBe(true);
  await s.ctx.close();
});

test('changes need the session token and a request from this site', async ({ browser }) => {
  const s = await sandbox(browser);
  const body = { gateId: s.gateId, plate: 'KA47K7489' };
  const lookup = '/api/gate/lookup';
  expect((await s.post(lookup, body, { 'x-csrf': '' })).status()).toBe(403);
  expect((await s.post(lookup, body, { origin: 'http://evil.example' })).status()).toBe(403);
  const noOrigin = await signedCall(s.page, s.csrf, 'POST', lookup, body);
  expect(noOrigin.status()).toBe(403);
  // The cookie and the token without the key of this browser (known issue 17).
  const unsigned = await s.ctx.request.post(lookup, {
    headers: { ...json, 'x-csrf': s.csrf, origin: BASE },
    data: body,
  });
  expect(unsigned.status()).toBe(401);
  expect(await unsigned.json()).toEqual({ error: { code: 'proof_missing' } });
  expect((await s.post(lookup, body)).status()).toBe(200);
  const anon = await browser.newContext({ baseURL: BASE });
  const r = await anon.request.post('/api/gate/lookup', {
    headers: { ...json, origin: BASE, 'x-csrf': 'x' },
    data: body,
  });
  expect(r.status()).toBe(401);
  await anon.close();
  await s.ctx.close();
});

test('headers, cookies and error answers do not leak', async ({ browser }) => {
  const s = await sandbox(browser);
  const res = await s.ctx.request.get('/login');
  const h = res.headers();
  expect(h['content-security-policy']).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('same-origin');
  // Only the gate screen may use the camera, to scan a visitor pass; it gets nothing else.
  const permissions = async (path: string) =>
    (await s.ctx.request.get(path)).headers()['permissions-policy'];
  const none = 'microphone=(), geolocation=(), payment=()';
  expect(await permissions('/account')).toBe(`camera=(), ${none}`);
  expect(await permissions('/gate')).toBe(`camera=(self), ${none}`);
  expect(h['x-powered-by']).toBeUndefined();
  const cookie = (await s.ctx.cookies()).find((c) => /gb_session/.test(c.name))!;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe('Lax');
  // errors: typed JSON, no stack, no file paths
  for (const [method, path, data] of [
    ['POST', '/api/gate/lookup', '{bad json'],
    ['POST', '/api/requests', '[]'],
    ['GET', '/api/does-not-exist', undefined],
  ] as const) {
    const r = await signedCall(s.page, s.csrf, method, path, data, { origin: BASE });
    const text = await r.text();
    // Our own errors are small JSON with a code; the framework's 404 page is HTML and is judged by status only.
    if ((r.headers()['content-type'] ?? '').includes('json')) {
      expect(text, path).toMatch(/^\{"error":\{"code":"[a-z_]+"\}\}$/);
    }
    expect(r.status()).toBeLessThan(500);
  }
  await s.ctx.close();
});

test('the front door: a signed-out visitor reaches the demo, and link previews have what they need', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text()); // a script or style refused by the CSP shows up here
  });
  await page.goto('/');
  expect(new URL(page.url()).pathname).toBe('/demo');
  await page.goto('/login');
  await expect(page).toHaveTitle('Sign in · GateBay');
  await page.getByRole('link', { name: 'Try the demo' }).click();
  await page.waitForURL(/\/demo$/);
  expect(problems).toEqual([]);

  const html = await (await ctx.request.get('/login')).text();
  const image = /property="og:image" content="([^"]+)"/.exec(html)?.[1];
  expect(image).toMatch(/^https?:\/\/[^/]+\/og\.png$/);
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  for (const [path, type] of [
    ['/og.png', 'image/png'],
    ['/favicon.ico', 'image/'],
  ] as const) {
    const r = await ctx.request.get(path);
    expect(r.status(), path).toBe(200);
    expect(r.headers()['content-type'], path).toContain(type);
  }
  const robots = await (await ctx.request.get('/robots.txt')).text();
  for (const line of [
    'Allow: /$',
    'Allow: /demo',
    'Allow: /login',
    'Disallow: /r/',
    'Disallow: /p/',
  ])
    expect(robots).toContain(line);
  await ctx.close();
});
