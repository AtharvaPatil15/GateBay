import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { createDb, escalateAndExpire } from '../packages/db/src/index';

/**
 * Stage 3 done-when (doc 08): the unknown-car scenario end to end, with approve, decline, timeout-escalate, expiry
 * and race cases. The guard raises the request on the phone screen, the company answers through the link in its
 * message (read from the demo outbox: nothing is sent anywhere), and the guard sees the answer without reloading.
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
const COMPANY = 'Brightpath Analytics';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });
const worker = createDb(process.env.DATABASE_URL_WORKER!, { poolMax: 1 });

const rand = (n: number) =>
  Array.from({ length: n }, () => 'BCDFGHJKLMNPRSTVWXZ'[Math.floor(Math.random() * 19)]).join('');
const stranger = () =>
  `MH${10 + Math.floor(Math.random() * 80)}${rand(2)}${1000 + Math.floor(Math.random() * 8999)}`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', creds.email);
  await page.fill('#password', creds.password);
  await page.locator('summary').click();
  await page.fill('#deviceKey', creds.key);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
}

/** The guard checks an unknown plate and asks the company. Returns the request id. */
async function raise(page: Page, plate: string): Promise<string> {
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult.ask')).toBeVisible();
  await page.selectOption('#ask-company', { label: COMPANY });
  await page.fill('#ask-purpose', 'Client meeting');
  await page.getByRole('button', { name: 'Ask the company' }).click();
  await expect(page.locator('.gresult')).toContainText(`Waiting for ${COMPANY}`);
  const r = await db.query(
    "SELECT id FROM access_request WHERE plate_norm=$1 AND status IN ('PENDING','ESCALATED')",
    [plate],
  );
  expect(r.rows).toHaveLength(1);
  return r.rows[0].id as string;
}

async function linkFor(requestId: string): Promise<string> {
  const r = await db.query(
    `SELECT body_rendered FROM notification WHERE access_request_id=$1 AND channel='EMAIL' ORDER BY created_at LIMIT 1`,
    [requestId],
  );
  const m = /\/r\/[\w-]+/.exec(r.rows[0].body_rendered as string);
  expect(m, 'the demo outbox keeps the link').not.toBeNull();
  return m![0];
}

test.describe.configure({ mode: 'serial' });
let original = '';
let building = '';
test.beforeAll(async () => {
  building = (
    await db.query(
      'SELECT b.id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE o.sandbox_id IS NULL ORDER BY b.created_at LIMIT 1',
    )
  ).rows[0].id as string;
  original = (await db.query('SELECT unknown_policy FROM building WHERE id=$1', [building])).rows[0]
    .unknown_policy as string;
  await db.query("UPDATE building SET unknown_policy='REQUIRE_APPROVAL' WHERE id=$1", [building]);
});
test.afterAll(async () => {
  await db.query('UPDATE building SET unknown_policy=$2 WHERE id=$1', [building, original]);
  await db.end();
  await worker.disconnect();
});

test('approve through the link, then the guard lets the car in once', async ({ page, browser }) => {
  const plate = stranger();
  await signIn(page);
  const id = await raise(page, plate);
  const link = await linkFor(id);

  // Opening the link changes nothing, however often a scanner opens it.
  const visitor = await browser.newPage();
  await visitor.goto(link);
  await visitor.goto(link);
  await expect(visitor.getByRole('button', { name: 'Approve' })).toBeVisible();
  expect(
    (await db.query('SELECT status FROM access_request WHERE id=$1', [id])).rows[0].status,
  ).toBe('PENDING');
  expect(
    (
      await db.query(
        'SELECT count(*)::int n FROM approval_token WHERE access_request_id=$1 AND used_at IS NOT NULL',
        [id],
      )
    ).rows[0].n,
  ).toBe(0);
  expect((await visitor.locator('body').innerText()).replace(/\s/g, '')).toContain(plate);

  await visitor.getByRole('button', { name: 'Approve' }).click();
  await expect(visitor.locator('.msg.ok')).toBeVisible();
  // The guard screen updates by itself.
  await expect(page.locator('.gresult.ok')).toContainText('Approved', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Let in' }).click();
  await expect(page.locator('.gmsg.ok')).toContainText('Entry recorded');

  const ev = (
    await db.query(
      "SELECT result, access_request_id FROM gate_event WHERE plate_norm=$1 AND direction='IN'",
      [plate],
    )
  ).rows;
  expect(ev).toHaveLength(1);
  expect(ev[0].access_request_id).toBe(id);
  expect(
    (await db.query('SELECT consumed_at FROM access_request WHERE id=$1', [id])).rows[0]
      .consumed_at,
  ).not.toBeNull();

  // The same link now says it was used.
  await visitor.goto(link);
  await expect(visitor.locator('.msg')).toBeVisible();
  await expect(visitor.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await visitor.close();
});

test('decline through the link, in Hindi', async ({ page, browser }) => {
  const plate = stranger();
  await signIn(page);
  const id = await raise(page, plate);
  const link = await linkFor(id);
  const visitor = await browser.newPage();
  await visitor.goto(`${link}?lang=hi`);
  await visitor.getByRole('button', { name: 'मना करें' }).click();
  await expect(visitor.locator('.msg.ok')).toContainText('मना किया गया');
  await expect(page.locator('.gresult.deny')).toContainText('Declined', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Turn away' }).click();
  expect(
    (await db.query('SELECT status FROM access_request WHERE id=$1', [id])).rows[0].status,
  ).toBe('DECLINED');
  await visitor.close();
});

test('no answer: escalated to the manager, then expired', async ({ page }) => {
  const plate = stranger();
  await signIn(page);
  const id = await raise(page, plate);

  await db.query(
    "UPDATE access_request SET deadline_at = now() - interval '2 minutes', hard_deadline_at = now() + interval '30 minutes' WHERE id=$1",
    [id],
  );
  await escalateAndExpire(worker, 'http://localhost:3000');
  await expect(page.locator('.gresult')).toContainText('building manager', { timeout: 15_000 });
  // The manager now holds an answer link of their own, next to the company admin's.
  expect(
    (
      await db.query(
        'SELECT count(DISTINCT recipient_user_id)::int n FROM approval_token WHERE access_request_id=$1',
        [id],
      )
    ).rows[0].n,
  ).toBeGreaterThanOrEqual(2);

  await db.query(
    "UPDATE access_request SET hard_deadline_at = now() - interval '1 minute' WHERE id=$1",
    [id],
  );
  await escalateAndExpire(worker, 'http://localhost:3000');
  await expect(page.locator('.gresult.deny')).toContainText('No answer in time', {
    timeout: 15_000,
  });
  expect(
    (await db.query('SELECT status FROM access_request WHERE id=$1', [id])).rows[0].status,
  ).toBe('EXPIRED');
});

test('race: two answers to one request, one wins', async ({ page, browser }) => {
  const plate = stranger();
  await signIn(page);
  const id = await raise(page, plate);
  const link = await linkFor(id);
  const a = await browser.newPage();
  const b = await browser.newPage();
  await a.goto(link);
  await b.goto(link);
  await Promise.all([
    a.getByRole('button', { name: 'Approve' }).click(),
    b.getByRole('button', { name: 'Decline' }).click(),
  ]);
  await a.waitForURL(/done=/);
  await b.waitForURL(/done=/);
  const status = (await db.query('SELECT status FROM access_request WHERE id=$1', [id])).rows[0]
    .status as string;
  expect(['APPROVED', 'DECLINED']).toContain(status);
  const ok = [a, b].filter((p) => /done=(approved|declined)\b/.test(p.url()));
  expect(ok).toHaveLength(1);
  await expect(page.locator('.gresult')).toContainText(
    status === 'APPROVED' ? 'Approved' : 'Declined',
    {
      timeout: 15_000,
    },
  );
  await a.close();
  await b.close();
});

test('the demo configuration sent nothing to a real provider', async () => {
  const r = await db.query(
    "SELECT status::text s, count(*)::int n FROM notification WHERE channel IN ('EMAIL','SMS') GROUP BY 1",
  );
  for (const row of r.rows)
    expect(['QUEUED', 'SUPPRESSED_DEMO', 'CANCELLED', 'FAILED']).toContain(row.s);
});
