import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { DirectoryService } from '../src/server/directory';
import { RequestService } from '../src/server/requests';
import type { AuthContext } from '../src/server/auth/types';
import { ID, PASSWORD, setup, signIn, type Fixture } from './helpers';

/** AC-PPL-7 through the service: what a change means for the person's sessions, sign-in and answer links. */
let f: Fixture;
let mgr: AuthContext;
let deviceKey: string;
const GUARD = { role: 'guard', companyId: null };
const ADMIN1 = { role: 'company_admin', companyId: ID.companyA1 };
const ADMIN2 = { role: 'company_admin', companyId: ID.companyA2 };

const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};

beforeAll(async () => {
  f = await setup();
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  deviceKey = (await f.auth.registerDevice(mgr, 'Member test phone')).key;
  // An ordinary account, so that the second step applies to it.
  await f.admin.query(`UPDATE "user" SET sandbox_id = NULL WHERE id = $1`, [ID.guardA]);
});
afterAll(async () => {
  await f.close();
});

describe('a manager changes a person', () => {
  it('a guard becomes a company admin: signed out, no device sign-in, and a code is asked for', async () => {
    const guard = await signIn(f, 'guard.a@example.com', deviceKey);
    await f.auth.changeMember(mgr, ID.guardA, GUARD, ADMIN1);
    expect(await f.fresh().authenticate(guard.token)).toBeNull();
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD, deviceKey }),
      'invalid_credentials',
    );
    const step = await f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD });
    expect(step.step).toBe('code');
    const { ctx } = await signIn(f, 'guard.a@example.com');
    expect(ctx).toMatchObject({ role: 'company_admin', companyId: ID.companyA1 });

    await f.auth.changeMember(mgr, ID.guardA, ADMIN1, GUARD);
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD }),
      'invalid_credentials',
    );
    expect((await signIn(f, 'guard.a@example.com', deviceKey)).ctx.role).toBe('guard');
  });

  it('a company admin who moves loses the old company at once, its answer links included', async () => {
    const before = await signIn(f, 'admin.a1@example.com');
    const requests = new RequestService(f.db, 'http://localhost:3000');
    const r = await requests.create(mgr, { plate: 'MH12MV0001', companyId: ID.companyA1 });
    const { rows } = await f.admin.query(
      `SELECT body_rendered FROM notification WHERE access_request_id = $1 AND channel = 'EMAIL'`,
      [r.id],
    );
    const link = /\/r\/([A-Za-z0-9_-]+)/.exec(rows[0].body_rendered)![1]!;

    await f.auth.changeMember(mgr, ID.adminA1, ADMIN1, ADMIN2);
    expect(await f.fresh().authenticate(before.token)).toBeNull();
    await rejects(requests.decideWithToken(link, true), 'forbidden');
    const after = await signIn(f, 'admin.a1@example.com');
    expect(after.ctx.companyId).toBe(ID.companyA2);
    const people = await new DirectoryService(f.db).listPeople(mgr);
    expect(people.find((p) => p.userId === ID.adminA1)).toMatchObject(ADMIN2);

    // Saving without a change ends nothing.
    await f.auth.changeMember(mgr, ID.adminA1, ADMIN2, ADMIN2);
    expect(await f.fresh().authenticate(after.token)).not.toBeNull();
    await f.auth.changeMember(mgr, ID.adminA1, ADMIN2, ADMIN1);
  });

  it('a page that is out of date changes nothing and says so', async () => {
    await rejects(f.auth.changeMember(mgr, ID.adminA1, ADMIN2, GUARD), 'member_changed');
  });

  it('refuses a missing company, a foreign company, another role, themselves and other callers', async () => {
    await rejects(
      f.auth.changeMember(mgr, ID.guardA, GUARD, { role: 'company_admin', companyId: null }),
      'company_required',
    );
    await rejects(
      f.auth.changeMember(mgr, ID.guardA, GUARD, {
        role: 'company_admin',
        companyId: ID.companyB1,
      }),
      'invalid_member',
    );
    for (const role of ['building_manager', 'platform_admin', ''])
      await rejects(
        f.auth.changeMember(mgr, ID.guardA, GUARD, { role, companyId: null }),
        'invalid_member',
      );
    await rejects(f.auth.changeMember(mgr, ID.mgrA, GUARD, ADMIN1), 'forbidden');
    const mgrB = (await signIn(f, 'mgr.b@example.com')).ctx;
    await rejects(f.auth.changeMember(mgrB, ID.guardA, GUARD, ADMIN1), 'forbidden');
    const admin = (await signIn(f, 'admin.a2@example.com')).ctx;
    await rejects(f.auth.changeMember(admin, ID.guardA, GUARD, ADMIN2), 'forbidden');
  });

  it('someone still invited can be changed, and the invitation keeps working', async () => {
    await f.auth.invite(mgr, {
      email: 'moved@example.com',
      displayName: 'Moved',
      role: 'guard',
    });
    const token = /token=([A-Za-z0-9_-]+)/.exec(f.mailer.last('moved@example.com')!.text)![1]!;
    const id = (await f.admin.query(`SELECT id FROM "user" WHERE email = 'moved@example.com'`))
      .rows[0].id as string;
    await f.auth.changeMember(mgr, id, GUARD, ADMIN1);
    await f.auth.acceptInvitation(token, PASSWORD);
    const { rows } = await f.admin.query(`SELECT status, mfa_enabled FROM "user" WHERE id = $1`, [
      id,
    ]);
    expect(rows).toEqual([{ status: 'ACTIVE', mfa_enabled: true }]);
  });
});
