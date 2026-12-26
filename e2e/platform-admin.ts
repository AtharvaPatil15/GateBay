import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type pg from 'pg';

/**
 * A platform admin for a browser test, made the way an operator makes one. Only the emailed code is not read from a
 * message (a production build keeps none): a known one is put in its place.
 */
const PASSWORD = 'a long test passphrase 123';
const CODE = '246810';

export async function signInAsPlatformAdmin(page: Page, db: pg.Pool, email: string): Promise<void> {
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'tools/admin-create.ts', email, 'Olive Ops'],
    {
      encoding: 'utf8',
    },
  );
  expect(r.status, r.stderr).toBe(0);
  await setPassword(page, /\/accept\?token=[\w-]+/.exec(r.stdout)![0]);
  await signIn(page, db, email);
}

export async function setPassword(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await page.fill('#password', PASSWORD);
  await page.fill('#again', PASSWORD);
  await page.getByRole('button', { name: 'Save password' }).click();
  await page.waitForURL(/\/login/);
}

export async function signIn(page: Page, db: pg.Pool, email: string): Promise<void> {
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/login\/code/);
  const { rows } = await db.query(
    `SELECT c.id FROM otp_challenge c JOIN "user" u ON u.id = c.user_id WHERE u.email = $1 ORDER BY c.created_at DESC LIMIT 1`,
    [email],
  );
  const hash = createHmac('sha256', process.env.APP_SECRET!)
    .update(`otp:${rows[0].id}:${CODE}`)
    .digest('hex');
  await db.query('UPDATE otp_challenge SET code_hash = $2 WHERE id = $1', [rows[0].id, hash]);
  await page.fill('#code', CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
