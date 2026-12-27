import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import type { AuthContext } from '../src/server/auth/types';
import { PlatformService } from '../src/server/platform';
import { ID, PASSWORD, env, setup, signIn, type Fixture } from './helpers';

/** AC-AUTH-12: from an empty installation to a building with a manager who can sign in. */
let f: Fixture;
let platform: PlatformService;
const ORG = 'Platform Test Estates';

beforeAll(async () => {
  f = await setup();
  platform = new PlatformService(f.db, 'https://gate.example.com');
});
afterAll(async () => {
  // Buildings made here are real ones, so the shared clean-up (sandboxes) does not reach them.
  await f.admin.query('DELETE FROM organisation WHERE name = $1', [ORG]);
  await f.close();
});

const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
};
const tokenOf = (text: string) => /\/accept\?token=([\w-]+)/.exec(text)![1]!;

const run = (...args: string[]) =>
  promisify(execFile)(process.execPath, ['--import', 'tsx', 'tools/admin-create.ts', ...args], {
    env: {
      ...process.env,
      DATABASE_URL_MIGRATE: env('DATABASE_URL_MIGRATE'),
      APP_URL: 'https://gate.example.com',
    },
  }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({
      code: e.code,
      out: e.stdout,
      err: e.stderr,
    }),
  );

const form = (email: string) => ({
  organisation: ORG,
  building: 'Pier House',
  gate: 'Main gate',
  managerName: 'Mina Rao',
  email,
});

describe('npm run admin:create', () => {
  it('prints a link that works once; the new admin needs the second step', async () => {
    const r = await run('Ops@example.com', 'Ops', 'Person');
    expect(r).toMatchObject({ code: 0, err: '' });
    const token = tokenOf(r.out);
    const row = await f.admin.query(
      `SELECT u.display_name, u.status, u.password_hash, m.role, m.building_id,
              t.expires_at > now() + interval '23 hours' AND t.expires_at < now() + interval '25 hours' AS one_day
         FROM "user" u JOIN membership m ON m.user_id = u.id JOIN auth_token t ON t.user_id = u.id
        WHERE u.email = 'ops@example.com'`,
    );
    expect(row.rows).toEqual([
      {
        display_name: 'Ops Person',
        status: 'INVITED',
        password_hash: null,
        role: 'platform_admin',
        building_id: null,
        one_day: true,
      },
    ]);

    await f.auth.acceptInvitation(token, PASSWORD);
    await rejects(f.auth.acceptInvitation(token, PASSWORD), 'link_invalid');
    expect((await f.fresh().login({ email: 'ops@example.com', password: PASSWORD })).step).toBe(
      'code',
    );
    const { ctx } = await signIn(f, 'ops@example.com');
    expect(ctx).toMatchObject({ role: 'platform_admin', buildingId: null, mfaPassed: true });
  });

  it('refuses an address that has an account, and prints no link', async () => {
    const before = await f.admin.query(`SELECT * FROM "user" WHERE email = 'mgr.a@example.com'`);
    const r = await run('MGR.A@example.com', 'Someone');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('already has an account');
    expect(
      (await f.admin.query(`SELECT * FROM "user" WHERE email = 'mgr.a@example.com'`)).rows,
    ).toEqual(before.rows);
  });

  it('refuses a missing name or a bad address', async () => {
    for (const args of [[], ['new@example.com'], ['not-an-address', 'Name']]) {
      const r = await run(...args);
      expect(r.code).toBe(1);
      expect(r.err).toContain('Usage');
    }
  });
});

describe('the platform service', () => {
  let pa: AuthContext;
  beforeAll(async () => {
    pa = (await signIn(f, 'platform@example.com')).ctx;
  });

  it('creates a building whose manager can accept the link and sign in there', async () => {
    const { link } = await platform.createBuilding(pa, form('Mina@example.com'));
    expect(link).toMatch(/^https:\/\/gate\.example\.com\/accept\?token=/);
    expect(f.mailer.last('mina@example.com')).toBeUndefined(); // shown on screen, never sent
    await f.auth.acceptInvitation(tokenOf(link), PASSWORD);
    const { ctx } = await signIn(f, 'mina@example.com');
    expect(ctx).toMatchObject({ role: 'building_manager', mfaPassed: true });

    const { buildings, sandboxes } = await platform.overview(pa);
    const mine = buildings.find((b) => b.id === ctx.buildingId)!;
    expect(mine).toMatchObject({
      organisation: ORG,
      name: 'Pier House',
      managers: [{ name: 'Mina Rao', email: 'mina@example.com', status: 'ACTIVE' }],
    });
    expect(mine.lastActivity).toBeInstanceOf(Date);
    expect(buildings.map((b) => b.id)).not.toContain(ID.buildingA);
    expect(sandboxes).toBeGreaterThanOrEqual(2);

    // the rows are in that building's log, naming the platform admin
    const log = await f.admin.query(
      `SELECT action, actor_kind, actor_id FROM audit_log WHERE building_id = $1 AND actor_kind = 'SUPPORT' ORDER BY id`,
      [mine.id],
    );
    expect(log.rows).toEqual([
      { action: 'platform.building_created', actor_kind: 'SUPPORT', actor_id: ID.pa },
      { action: 'user.invited', actor_kind: 'SUPPORT', actor_id: ID.pa },
    ]);

    // another manager, and a second link for the same person when the first is lost
    const first = await platform.inviteManager(pa, mine.id, {
      managerName: 'Two',
      email: 'two@example.com',
    });
    const second = await platform.inviteManager(pa, mine.id, {
      managerName: 'Two',
      email: 'two@example.com',
    });
    await rejects(f.auth.acceptInvitation(tokenOf(first.link), PASSWORD), 'link_invalid');
    await f.auth.acceptInvitation(tokenOf(second.link), PASSWORD);
  });

  it('refuses bad input and addresses in use, and leaves nothing behind', async () => {
    const count = async () => (await platform.overview(pa)).buildings.length;
    const before = await count();
    await rejects(platform.createBuilding(pa, form('mgr.a@example.com')), 'email_unavailable');
    await rejects(platform.createBuilding(pa, form('nope')), 'invalid_building');
    for (const k of ['organisation', 'building', 'gate', 'managerName'])
      await rejects(
        platform.createBuilding(pa, { ...form('new@example.com'), [k]: '  ' }),
        'invalid_building',
      );
    expect(await count()).toBe(before);
    const who = { managerName: 'X', email: 'new@example.com' };
    await rejects(platform.inviteManager(pa, ID.buildingA, who), 'not_found'); // a sandbox building
    await rejects(platform.inviteManager(pa, 'nonsense', who), 'not_found');
  });

  it('gives every other role, and a sandbox user, nothing', async () => {
    const mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
    const callers: [AuthContext, string][] = [
      [mgr, 'forbidden'],
      [(await signIn(f, 'admin.a1@example.com')).ctx, 'forbidden'],
      [(await signIn(f, 'admin.a2@example.com')).ctx, 'forbidden'], // in a sandbox
      [{ ...mgr, role: 'guard' }, 'forbidden'],
      [{ ...pa, sandbox: true }, 'forbidden'],
      [{ ...pa, mfaPassed: false }, 'mfa_required'],
      // even if the app got the role wrong, the database looks at the account
      [{ ...mgr, role: 'platform_admin' }, 'forbidden'],
    ];
    for (const [ctx, code] of callers) {
      await rejects(platform.overview(ctx), code);
      await rejects(platform.createBuilding(ctx, form('new@example.com')), code);
      await rejects(
        platform.inviteManager(ctx, ID.buildingA, { managerName: 'X', email: 'new@example.com' }),
        code,
      );
    }
  });
});
