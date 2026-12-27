import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@gatebay/db';
import { PASS_PAGE, PassService } from '../src/server/passes';
import type { AuthContext } from '../src/server/auth/types';
import { ID, setup, signIn, type Fixture } from './helpers';

/** An active pass opens the gate, so whoever may revoke it must be able to find it, however many came after it. */
describe('the pass list', () => {
  let f: Fixture;
  let passes: PassService;
  let mgr: AuthContext;
  let ca1: AuthContext;
  let ca2: AuthContext;
  let oldest: string;

  beforeAll(async () => {
    f = await setup();
    passes = new PassService(f.db, f.config.APP_SECRET, 'http://localhost:3000');
    mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
    ca1 = (await signIn(f, 'admin.a1@example.com')).ctx;
    ca2 = (await signIn(f, 'admin.a2@example.com')).ctx;
    await f.admin.query('DELETE FROM visitor_pass WHERE building_id = $1', [ID.buildingA]);
    // one that is still active, then many newer ones that are over in one way or another
    oldest = (
      await f.admin.query(
        `INSERT INTO visitor_pass (building_id, company_id, visitor_name, plate_norm, code_hmac, token_hash, valid_from, valid_to, created_at)
         VALUES ($1,$2,'Old 50% Active','MH12PL0001','pl-old','pl-old', now() - interval '20 days', now() + interval '1 day', now() - interval '20 days')
         RETURNING id`,
        [ID.buildingA, ID.companyA1],
      )
    ).rows[0].id as string;
    await f.admin.query(
      `INSERT INTO visitor_pass (building_id, company_id, visitor_name, status, code_hmac, token_hash, valid_from, valid_to, created_at)
       SELECT $1, $2, 'Over ' || g, (ARRAY['REVOKED','EXPIRED','ACTIVE'])[1 + g % 3]::pass_status, 'pl-' || g, 'pl-' || g,
              now() - interval '3 days', now() - interval '2 days', now() - make_interval(mins => g)
         FROM generate_series(1, 120) g`,
      [ID.buildingA, ID.companyA1],
    );
  });
  afterAll(async () => {
    await f.close();
  });

  it('starts with the passes that still open the gate, however old they are', async () => {
    const first = await passes.list(mgr);
    expect(first.total).toBe(121);
    expect(first.rows).toHaveLength(PASS_PAGE);
    expect(first.rows[0]).toMatchObject({ id: oldest, status: 'ACTIVE' });
    // a pass past its end is not active, whether or not the worker has marked it yet
    expect(first.rows.slice(1).some((p) => p.status === 'ACTIVE')).toBe(false);
  });

  it('pages through all of them, each once', async () => {
    const seen = new Set<string>();
    const { total } = await passes.list(mgr);
    for (let page = 1; page <= Math.ceil(total / PASS_PAGE); page++)
      for (const p of (await passes.list(mgr, { page })).rows) seen.add(p.id);
    expect(seen.size).toBe(total);
    // past the end is the last page, not an empty one
    expect((await passes.list(mgr, { page: 99 })).page).toBe(Math.ceil(total / PASS_PAGE));
  });

  it('is searched by visitor or plate, taking the typed text as it is', async () => {
    const find = async (search: string) =>
      (await passes.list(mgr, { search })).rows.map((p) => p.visitorName);
    expect(await find('old 50%')).toEqual(['Old 50% Active']);
    expect(await find('%')).toEqual(['Old 50% Active']);
    expect(await find('_ver')).toEqual([]);
    expect(await find('mh 12 pl-0001')).toEqual(['Old 50% Active']);
    expect(await find('over 120')).toEqual(['Over 120']);
    expect(await find('\u0000')).toEqual([]);
  });

  it('one pass is read by its id, within the caller’s scope only', async () => {
    expect(await passes.get(ca1, oldest)).toMatchObject({ visitorName: 'Old 50% Active' });
    expect(await passes.get(ca2, oldest)).toBeNull();
    expect(await passes.get(mgr, 'not-an-id')).toBeNull();
    expect((await passes.list(ca2)).total).toBe(0);
  });

  it('only a refusal by the database reads as “not found”; any other failure is not hidden', async () => {
    await expect(passes.revoke(ca2, oldest)).rejects.toMatchObject({ code: 'not_found' });
    const broken = {
      withContext: () => Promise.reject(new Error('connection lost')),
    } as unknown as Db;
    const service = new PassService(broken, f.config.APP_SECRET, 'http://localhost:3000');
    await expect(service.revoke(mgr, oldest)).rejects.toThrow('connection lost');
    expect(await passes.revoke(mgr, oldest)).toBe(true);
  });
});
