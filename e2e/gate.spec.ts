import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

/**
 * Stage 2 done-when (doc 08): a guard runs 20 entries, some of them offline, and the log matches. Twelve registered
 * vehicles online, one unknown vehicle (admitted and flagged), one blocklisted plate (denied), then, with the
 * network off, five registered vehicles and one unknown vehicle. Back online, everything syncs once.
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

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_ADMIN, max: 2 });
test.afterAll(async () => db.end());

const rand = (n: number) =>
  Array.from({ length: n }, () => 'BCDFGHJKLMNPRSTVWXZ'[Math.floor(Math.random() * 19)]).join('');
const digits = () => String(1000 + Math.floor(Math.random() * 8999));
const stranger = () => `MH${10 + Math.floor(Math.random() * 80)}${rand(2)}${digits()}`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', creds.email);
  await page.fill('#password', creds.password);
  await page.locator('summary').click();
  await page.fill('#deviceKey', creds.key);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/gate/);
}

async function checkIn(page: Page, plate: string) {
  await page.fill('#gate-plate', plate);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.gresult')).toBeVisible();
}

test('twenty entries, six of them offline', async ({ page, context }) => {
  const b = (
    await db.query(
      'SELECT b.id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE o.sandbox_id IS NULL ORDER BY b.created_at LIMIT 1',
    )
  ).rows[0].id as string;
  const original = (await db.query('SELECT unknown_policy FROM building WHERE id=$1', [b])).rows[0]
    .unknown_policy as string;
  const blocked = stranger();
  const unknownOn = stranger();
  const unknownOff = stranger();
  try {
    await db.query("UPDATE building SET unknown_policy='ADMIT_AND_FLAG' WHERE id=$1", [b]);
    await db.query(
      'INSERT INTO blocklist_entry (building_id, plate_norm, reason) VALUES ($1,$2,$3)',
      [b, blocked, 'e2e test'],
    );
    const reg = (
      await db.query(
        `SELECT v.plate_norm FROM vehicle v JOIN company c ON c.id = v.company_id
         WHERE v.building_id=$1 AND v.active AND c.status='ACTIVE' AND (v.valid_until IS NULL OR v.valid_until >= current_date)
           AND NOT EXISTS (SELECT 1 FROM vehicle_inside i WHERE i.building_id=v.building_id AND i.plate_norm=v.plate_norm)
         ORDER BY v.plate_norm LIMIT 17`,
        [b],
      )
    ).rows.map((r) => r.plate_norm as string);
    expect(reg).toHaveLength(17);
    const before = (
      await db.query('SELECT count(*)::int AS n FROM gate_event WHERE building_id=$1', [b])
    ).rows[0].n as number;

    await signIn(page);
    await expect(page.locator('.gcount')).toBeVisible();
    // Let the saved plate list finish loading before the network goes away.
    await page.waitForFunction(async () => {
      const dbs = await indexedDB.databases();
      return dbs.some((d) => d.name === 'gatebay-gate');
    });
    await page.waitForTimeout(1500);

    // Online: twelve registered, one unknown, one blocklisted.
    for (const p of reg.slice(0, 12)) {
      await checkIn(page, p);
      await expect(page.locator('.gresult.ok, .gresult.flag')).toBeVisible();
      await page.getByRole('button', { name: 'Let in' }).click();
      await expect(page.locator('.gmsg.ok')).toContainText('Entry recorded');
    }
    await checkIn(page, unknownOn);
    await expect(page.locator('.gresult.flag')).toBeVisible();
    await page.getByRole('button', { name: 'Let in' }).click();
    await expect(page.locator('.gmsg.ok')).toBeVisible();

    await checkIn(page, blocked);
    await expect(page.locator('.gresult.deny')).toContainText('blocklist');
    await expect(page.getByRole('button', { name: 'Let in' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();

    // Offline: five registered, one unknown.
    await context.setOffline(true);
    for (const p of reg.slice(12, 17)) {
      await checkIn(page, p);
      await expect(page.locator('.gresult')).toContainText('Registered vehicle');
      await page.getByRole('button', { name: 'Let in' }).click();
      await expect(page.locator('.gmsg.info')).toContainText('Saved on this phone');
    }
    await checkIn(page, unknownOff);
    await expect(page.locator('.gresult')).toContainText('Not in the saved list');
    await page.getByRole('button', { name: 'Let in' }).click();
    await expect(page.locator('.gbanner.warn')).toContainText('6 not synced');

    // Back online: the queue empties by itself.
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.locator('.gbanner.warn')).toHaveCount(0, { timeout: 20_000 });

    const rows = (
      await db.query(
        `SELECT plate_norm, direction, result, flagged FROM gate_event WHERE building_id=$1 ORDER BY created_at OFFSET $2`,
        [b, before],
      )
    ).rows;
    expect(rows).toHaveLength(20);
    const by = (p: string) => rows.filter((r) => r.plate_norm === p);
    expect(by(blocked)).toMatchObject([{ result: 'DENIED' }]);
    for (const p of [unknownOn, unknownOff]) {
      expect(by(p)).toMatchObject([{ direction: 'IN', result: 'ALLOWED_FLAGGED', flagged: true }]);
    }
    for (const p of reg) expect(by(p)).toMatchObject([{ direction: 'IN' }]);
    const inside = (
      await db.query('SELECT count(*)::int AS n FROM vehicle_inside WHERE building_id=$1', [b])
    ).rows[0].n as number;
    expect(inside).toBeGreaterThanOrEqual(19);

    // Everyone leaves through the screen, and the counters return to what they were.
    await page.reload();
    const out = page.getByRole('button', { name: 'Check out' });
    await expect(out.first()).toBeVisible();
    while ((await out.count()) > 0) {
      const n = await out.count();
      await out.first().click();
      await page.getByRole('button', { name: 'Confirm exit' }).click();
      // The row stays a moment to say what happened, then goes.
      await expect(page.locator('.gleft').last()).toContainText('Exit recorded');
      await expect(out).toHaveCount(n - 1, { timeout: 10_000 });
    }
    const left = (
      await db.query('SELECT count(*)::int AS n FROM vehicle_inside WHERE building_id=$1', [b])
    ).rows[0].n as number;
    expect(left).toBe(0);
  } finally {
    await db.query('DELETE FROM blocklist_entry WHERE building_id=$1 AND plate_norm=$2', [
      b,
      blocked,
    ]);
    await db.query('UPDATE building SET unknown_policy=$2 WHERE id=$1', [b, original]);
  }
});
