import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createDb, sweepLimits, type Limit } from '../src/index';
import { clearLocalLimits } from '../src/dev-admin';
import { env } from './helpers';

/** The counters behind every limit (known issues 12, 42, 47), against the real functions. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const worker = new pg.Pool({ connectionString: env('DATABASE_URL_WORKER'), max: 1 });
const secret = randomUUID();
const web = createDb(env('DATABASE_URL_APP'), { poolMax: 8, limitSecret: secret });
const otherWeb = createDb(env('DATABASE_URL_APP'), { poolMax: 8, limitSecret: secret });
const workerDb = createDb(env('DATABASE_URL_WORKER'), { poolMax: 1 });

const five: Limit = { name: 'test-five', max: 5, seconds: 60 };
const two: Limit = { name: 'test-two', max: 2, seconds: 60 };
const count = async () =>
  (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM rate_limit')).rows[0]!.n;
const endWindows = () =>
  admin.query(`UPDATE rate_limit SET window_end = now() - interval '1 second'`);

afterEach(async () => {
  await admin.query('DELETE FROM rate_limit');
});
afterAll(async () => {
  await Promise.all([web.disconnect(), otherWeb.disconnect(), workerDb.disconnect()]);
  await Promise.all([admin.end(), app.end(), worker.end()]);
});

describe('taking an attempt', () => {
  it('lets exactly the limit through when forty arrive at once in two processes', async () => {
    const out = await Promise.all(
      Array.from({ length: 40 }, (_, i) => (i % 2 ? web : otherWeb).limits.take([five, 'k'])),
    );
    expect(out.filter(Boolean)).toHaveLength(5);
  });

  it('counts on every key or on none, and parallel calls with the keys in another order do not deadlock', async () => {
    const out = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        i % 2
          ? web.limits.take([five, 'wide'], [two, 'narrow'])
          : otherWeb.limits.take([two, 'narrow'], [five, 'wide']),
      ),
    );
    expect(out.filter(Boolean)).toHaveLength(2);
    // the 28 refused calls left nothing on the wide key: three of its five are still free
    const rest = [];
    for (let i = 0; i < 4; i++) rest.push(await web.limits.take([five, 'wide']));
    expect(rest).toEqual([true, true, true, false]);
  });

  it('keeps keys and limits apart', async () => {
    for (let i = 0; i < 2; i++) await web.limits.take([two, 'a']);
    expect(await web.limits.take([two, 'a'])).toBe(false);
    expect(await web.limits.take([two, 'b'])).toBe(true);
    expect(await web.limits.take([five, 'a'])).toBe(true);
  });

  it('starts again when the window has ended, even if the old row was never removed', async () => {
    for (let i = 0; i < 2; i++) await web.limits.take([two, 'a']);
    await endWindows();
    expect(await web.limits.take([two, 'a'])).toBe(true);
    expect(await web.limits.take([two, 'a'])).toBe(true);
    expect(await web.limits.take([two, 'a'])).toBe(false);
  });

  it('a refused attempt does not make the wait longer', async () => {
    const end = async () =>
      (await admin.query<{ e: Date }>('SELECT window_end AS e FROM rate_limit')).rows[0]!.e;
    for (let i = 0; i < 2; i++) await web.limits.take([two, 'a']);
    const before = await end();
    expect(await web.limits.take([two, 'a'])).toBe(false);
    expect(await end()).toEqual(before);
  });
});

describe('giving back', () => {
  it('refund returns one attempt, never more than were counted; clear returns all', async () => {
    for (let i = 0; i < 2; i++) await web.limits.take([two, 'a']);
    await web.limits.refund([two, 'a']);
    expect(await web.limits.take([two, 'a'])).toBe(true);
    expect(await web.limits.take([two, 'a'])).toBe(false);
    for (let i = 0; i < 5; i++) await web.limits.refund([two, 'a']);
    expect(await count()).toBe(0);
    for (let i = 0; i < 2; i++) expect(await web.limits.take([two, 'a'])).toBe(true);
    expect(await web.limits.take([two, 'a'])).toBe(false);
    await web.limits.clear([two, 'a']);
    expect(await web.limits.take([two, 'a'])).toBe(true);
  });
});

describe('who can reach the counters', () => {
  it('no role touches the table; the web role counts, only the worker removes', async () => {
    for (const p of [app, worker])
      for (const sql of [
        'SELECT * FROM rate_limit',
        `INSERT INTO rate_limit VALUES ('x', 1, now())`,
        'UPDATE rate_limit SET hits = 1',
        'DELETE FROM rate_limit',
      ])
        await expect(p.query(sql)).rejects.toThrow(/permission denied/);
    await expect(app.query('SELECT rate_limit_sweep()')).rejects.toThrow(/permission denied/);
    for (const call of [
      `rate_limit_take(ARRAY['x'], ARRAY[1], ARRAY[60])`,
      `rate_limit_refund(ARRAY['x'])`,
      `rate_limit_clear(ARRAY['x'])`,
    ])
      await expect(worker.query(`SELECT ${call}`)).rejects.toThrow(/permission denied/);
  });

  it('stores a keyed hash, not the key', async () => {
    await web.limits.take([five, 'asha@example.com|203.0.113.9']);
    const rows = (await admin.query<{ key_hash: string }>('SELECT * FROM rate_limit')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.key_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('trouble', () => {
  it('an unreachable database or a missing secret is an error, never "allowed"', async () => {
    const down = createDb('postgresql://nobody:x@127.0.0.1:1/none', { limitSecret: secret });
    await expect(down.limits.take([five, 'a'])).rejects.toThrow();
    await expect(down.limits.refund([five, 'a'])).resolves.toBeUndefined();
    await down.disconnect();
    await expect(workerDb.limits.take([five, 'a'])).rejects.toThrow(/limitSecret/);
  });
});

describe('starting a browser test run with empty counters', () => {
  it('clears them on this machine and refuses any other host, however it is written', async () => {
    await web.limits.take([two, 'a']);
    for (const url of [
      undefined,
      'postgresql://postgres:x@db.example.com:5432/gatebay',
      'postgresql://postgres:x@localhost.example.com:5432/gatebay',
      'postgresql://postgres:x@localhost:5432/gatebay?host=db.example.com',
    ])
      await expect(clearLocalLimits(url)).rejects.toThrow(/must be set|refusing/);
    expect(await count()).toBe(1);
    await clearLocalLimits(env('DATABASE_URL_ADMIN'));
    expect(await count()).toBe(0);
  });
});

describe('the worker', () => {
  it('removes counters whose window has ended and leaves the rest', async () => {
    await web.limits.take([two, 'old']);
    await endWindows();
    await web.limits.take([two, 'new']);
    expect(await sweepLimits(workerDb)).toEqual({ counters: 1 });
    expect(await count()).toBe(1);
    expect(await sweepLimits(workerDb)).toEqual({ counters: 0 });
  });
});
