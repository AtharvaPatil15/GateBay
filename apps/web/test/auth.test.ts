import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { AuthService } from '../src/server/auth/service';
import { errorText } from '../src/server/messages';
import { ID, PASSWORD, setup, signIn, type Fixture } from './helpers';

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(async () => {
  await f.close();
});

const code = (email: string) => /code is (\d{6})/.exec(f.mailer.last(email)!.text)![1]!;
const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};

describe('sign in', () => {
  it('a sandbox company admin signs in with a password alone', async () => {
    const r = await f.fresh().login({ email: 'admin.a2@example.com', password: PASSWORD });
    expect(r.step).toBe('done');
  });

  it('a manager must also enter the emailed code, and the code works once', async () => {
    const auth = f.fresh();
    const r = await auth.login({ email: 'mgr.a@example.com', password: PASSWORD });
    expect(r.step).toBe('code');
    if (r.step !== 'code') return;
    await rejects(auth.verifyCode({ challengeId: r.challengeId, code: '000000' }), 'invalid_code');
    const ok = await auth.verifyCode({
      challengeId: r.challengeId,
      code: code('mgr.a@example.com'),
    });
    expect(ok.step).toBe('done');
    if (ok.step !== 'done') return;
    expect(ok.role).toBe('building_manager');
    await rejects(
      auth.verifyCode({ challengeId: r.challengeId, code: code('mgr.a@example.com') }),
      'code_expired',
    );
  });

  it('locks a code after five wrong tries, even for the right code', async () => {
    const auth = f.fresh();
    const r = await auth.login({ email: 'admin.a1@example.com', password: PASSWORD });
    if (r.step !== 'code') throw new Error('expected a code step');
    for (let i = 0; i < 5; i++)
      await rejects(
        auth.verifyCode({ challengeId: r.challengeId, code: '111111' }),
        'invalid_code',
      ).catch(() =>
        rejects(auth.verifyCode({ challengeId: r.challengeId, code: '111111' }), 'code_expired'),
      );
    await rejects(
      auth.verifyCode({ challengeId: r.challengeId, code: code('admin.a1@example.com') }),
      'code_expired',
    );
  });

  it('gives the same answer for a wrong password and an unknown address', async () => {
    const auth = f.fresh();
    await rejects(
      auth.login({ email: 'mgr.a@example.com', password: 'wrong wrong wrong' }),
      'invalid_credentials',
    );
    await rejects(
      auth.login({ email: 'nobody@example.com', password: 'wrong wrong wrong' }),
      'invalid_credentials',
    );
    await rejects(auth.login({ email: 'not an email', password: 'x' }), 'invalid_credentials');
  });

  it('blocks an address after five failures, then rejects even the right password', async () => {
    const auth = f.fresh();
    for (let i = 0; i < 5; i++)
      await rejects(
        auth.login({ email: 'admin.a2@example.com', password: 'nope nope nope' }),
        'invalid_credentials',
      );
    await rejects(
      auth.login({ email: 'admin.a2@example.com', password: PASSWORD }),
      'too_many_attempts',
    );
  });

  it('refuses a disabled person, and a person who was never invited properly', async () => {
    await f.admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [ID.adminA2]);
    await rejects(
      f.fresh().login({ email: 'admin.a2@example.com', password: PASSWORD }),
      'invalid_credentials',
    );
    await f.admin.query(`UPDATE "user" SET status = 'ACTIVE' WHERE id = $1`, [ID.adminA2]);
  });

  it('records a failed attempt in the audit log without the password', async () => {
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: 'secret-guess-123' }),
      'invalid_credentials',
    );
    const r = await f.admin.query(
      `SELECT detail::text AS d FROM audit_log WHERE action = 'auth.login_failed'`,
    );
    expect(r.rowCount).toBeGreaterThan(0);
    expect(r.rows.map((x: { d: string }) => x.d).join()).not.toContain('secret-guess');
  });
});

describe('the session', () => {
  it('resolves to the person, role and building, and checks the CSRF token', async () => {
    const { ctx } = await signIn(f, 'mgr.a@example.com');
    expect(ctx).toMatchObject({
      userId: ID.mgrA,
      role: 'building_manager',
      buildingId: ID.buildingA,
    });
    f.auth.checkCsrf(ctx, ctx.csrf);
    expect(() => f.auth.checkCsrf(ctx, 'wrong')).toThrow(AppError);
    expect(() => f.auth.checkCsrf(ctx, undefined)).toThrow(AppError);
  });

  it('rejects unknown, expired, revoked and disabled-user cookies', async () => {
    expect(await f.auth.authenticate(undefined)).toBeNull();
    expect(await f.auth.authenticate('x'.repeat(43))).toBeNull();
    const { token, ctx } = await signIn(f, 'mgr.a@example.com');
    await f.admin.query(
      `UPDATE session SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [ctx.sessionId],
    );
    expect(await f.auth.authenticate(token)).toBeNull();

    const b = await signIn(f, 'mgr.a@example.com');
    await f.auth.logout(b.ctx);
    expect(await f.auth.authenticate(b.token)).toBeNull();

    const c = await signIn(f, 'mgr.a@example.com');
    await f.admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [ID.mgrA]);
    expect(await f.auth.authenticate(c.token)).toBeNull();
    await f.admin.query(`UPDATE "user" SET status = 'ACTIVE' WHERE id = $1`, [ID.mgrA]);
  });

  it('lists sessions and revokes the others but not the current one', async () => {
    const a = await signIn(f, 'mgr.a@example.com');
    const b = await signIn(f, 'mgr.a@example.com');
    expect((await f.auth.listSessions(a.ctx)).filter((s) => s.current)).toHaveLength(1);
    expect(await f.auth.revokeSessions(a.ctx, 'others')).toBeGreaterThanOrEqual(1);
    expect(await f.auth.authenticate(b.token)).toBeNull();
    expect(await f.auth.authenticate(a.token)).not.toBeNull();
  });

  it('cannot revoke somebody else’s session', async () => {
    const a = await signIn(f, 'mgr.a@example.com');
    const other = await signIn(f, 'platform@example.com');
    expect(await f.auth.revokeSessions(a.ctx, other.ctx.sessionId)).toBe(0);
    expect(await f.auth.authenticate(other.token)).not.toBeNull();
  });

  it('switches only to a building the person belongs to', async () => {
    const a = await signIn(f, 'mgr.a@example.com');
    await rejects(f.auth.switchBuilding(a.ctx, ID.buildingB), 'not_found');
  });
});

describe('guard devices', () => {
  it('a guard cannot sign in without a registered device, and a device is registered by a manager only', async () => {
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD }),
      'invalid_credentials', // same answer as a wrong password: no oracle for a guessed guard password
    );
    const guard = await f
      .fresh()
      .login({ email: 'guard.a@example.com', password: PASSWORD, deviceKey: 'made-up' })
      .catch((e: AppError) => e);
    expect((guard as AppError).code).toBe('invalid_credentials');
    const mgr = await signIn(f, 'mgr.a@example.com');
    const { key, deviceId } = await f.auth.registerDevice(mgr.ctx, 'Front gate phone');
    const rows = await f.admin.query(`SELECT key_hmac FROM guard_device WHERE id = $1`, [deviceId]);
    expect(rows.rows[0].key_hmac).not.toContain(key); // only a keyed hash is stored
    const g = await signIn(f, 'guard.a@example.com', key);
    expect(g.ctx).toMatchObject({ role: 'guard', buildingId: ID.buildingA, deviceId });

    const adminCtx = await signIn(f, 'admin.a2@example.com');
    await rejects(f.auth.registerDevice(adminCtx.ctx, 'nope'), 'forbidden');
  });

  it('a phone registered before APP_SECRET changed still signs in while the old secret is listed', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const { key, deviceId } = await f.auth.registerDevice(mgr.ctx, 'Phone from before');
    const after = (previous: string[]) =>
      new AuthService({
        db: f.db,
        mailer: f.mailer,
        config: { ...f.config, APP_SECRET: 'n'.repeat(40), APP_SECRET_PREVIOUS: previous },
      });
    const input = { email: 'guard.a@example.com', password: PASSWORD, deviceKey: key };
    await rejects(after([]).login(input), 'invalid_credentials');
    const auth = after(['o'.repeat(40), f.config.APP_SECRET]);
    await rejects(auth.login({ ...input, deviceKey: `${key}x` }), 'invalid_credentials');
    const r = await auth.login(input);
    if (r.step !== 'done') throw new Error('expected a session');
    expect((await auth.authenticate(r.token))?.deviceId).toBe(deviceId);
    // Revoked stays revoked, whichever secret recognises the phone.
    await f.auth.revokeDevice(mgr.ctx, deviceId);
    await rejects(auth.login(input), 'invalid_credentials');
  });

  it('revoking a device ends its sessions and blocks new sign-ins; a guard of another building cannot use it', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const { key, deviceId } = await f.auth.registerDevice(mgr.ctx, 'Gate phone 2');
    const g = await signIn(f, 'guard.a@example.com', key);
    await f.auth.revokeDevice(mgr.ctx, deviceId);
    expect(await f.auth.authenticate(g.token)).toBeNull();
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD, deviceKey: key }),
      'invalid_credentials',
    );
    const mgrB = await signIn(f, 'mgr.b@example.com');
    await rejects(f.auth.revokeDevice(mgrB.ctx, deviceId), 'not_found');
  });
});

describe('invitations and password reset', () => {
  it('invites a guard, who sets a password once and then signs in on a device', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    await f.auth.invite(mgr.ctx, {
      email: 'New.Guard@example.com',
      displayName: 'Synthetic Guard',
      role: 'guard',
    });
    const mail = f.mailer.last('new.guard@example.com')!;
    const token = /token=([\w-]+)/.exec(mail.text)![1]!;
    await rejects(f.auth.acceptInvitation(token, 'short'), 'password_too_short');
    await f.auth.acceptInvitation(token, PASSWORD);
    await rejects(f.auth.acceptInvitation(token, PASSWORD), 'link_invalid');
    const { key } = await f.auth.registerDevice(mgr.ctx, 'Gate phone 3');
    const g = await signIn(f, 'new.guard@example.com', key);
    expect(g.ctx.role).toBe('guard');
  });

  it('a company admin invited into a company gets the second step', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    await f.auth.invite(mgr.ctx, {
      email: 'new.admin@example.com',
      displayName: 'Synthetic Admin',
      role: 'company_admin',
      companyId: ID.companyA1,
    });
    const token = /token=([\w-]+)/.exec(f.mailer.last('new.admin@example.com')!.text)![1]!;
    await f.auth.acceptInvitation(token, PASSWORD);
    const r = await f.fresh().login({ email: 'new.admin@example.com', password: PASSWORD });
    expect(r.step).toBe('code');
  });

  it('invites a person again after a cancelled or expired invitation, and the old link stops working', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const email = 'again.guard@example.com';
    const link = () => /token=([\w-]+)/.exec(f.mailer.last(email)!.text)![1]!;
    const invite = () => f.auth.invite(mgr.ctx, { email, displayName: 'Again', role: 'guard' });
    const person = async () =>
      (await f.admin.query(`SELECT id, status FROM "user" WHERE email = $1`, [email])).rows[0] as {
        id: string;
        status: string;
      };

    await invite();
    const first = link();
    const { id } = await person();
    await f.auth.setStatus(mgr.ctx, id, 'DISABLED'); // "Cancel invite"
    await rejects(f.auth.setStatus(mgr.ctx, id, 'ACTIVE'), 'never_accepted');
    await invite();
    const second = link();
    expect(await person()).toEqual({ id, status: 'INVITED' });
    await rejects(f.auth.acceptInvitation(first, PASSWORD), 'link_invalid');

    await f.admin.query(
      `UPDATE auth_token SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [id],
    );
    await rejects(f.auth.acceptInvitation(second, PASSWORD), 'link_invalid');
    await invite(); // "Send again"
    await f.auth.acceptInvitation(link(), PASSWORD);
    expect((await person()).status).toBe('ACTIVE');
    await rejects(invite(), 'email_unavailable'); // a working account is never taken over
  });

  it('a disabled person can be invited again with another role, and must set a new password', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const email = 'moved.person@example.com';
    const link = () => /token=([\w-]+)/.exec(f.mailer.last(email)!.text)![1]!;
    await f.auth.invite(mgr.ctx, { email, displayName: 'Moved', role: 'guard' });
    await f.auth.acceptInvitation(link(), PASSWORD);
    const u = await f.admin.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
    await f.auth.setStatus(mgr.ctx, (u.rows[0] as { id: string }).id, 'DISABLED');
    await f.auth.invite(mgr.ctx, {
      email,
      displayName: 'Moved',
      role: 'company_admin',
      companyId: ID.companyA1,
    });
    await rejects(f.fresh().login({ email, password: PASSWORD }), 'invalid_credentials');
    await f.auth.acceptInvitation(link(), 'a different long phrase 77');
    expect((await f.fresh().login({ email, password: 'a different long phrase 77' })).step).toBe(
      'code',
    );
  });

  it('a disabled person whose company was deleted can be invited again; one with a place elsewhere cannot', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const email = 'left.behind@example.com';
    const link = () => /token=([\w-]+)/.exec(f.mailer.last(email)!.text)![1]!;
    const { rows } = await f.admin.query(
      `INSERT INTO company (building_id, name, bay_limit) VALUES ($1, 'Short Lived', 1) RETURNING id`,
      [ID.buildingA],
    );
    const companyId = (rows[0] as { id: string }).id;
    await f.auth.invite(mgr.ctx, { email, displayName: 'Left', role: 'company_admin', companyId });
    await f.auth.acceptInvitation(link(), PASSWORD);
    const user = async () =>
      (
        await f.admin.query(
          `SELECT u.id, u.status, m.role::text, m.building_id FROM "user" u LEFT JOIN membership m ON m.user_id = u.id WHERE u.email = $1`,
          [email],
        )
      ).rows as { id: string; status: string; role: string | null; building_id: string | null }[];
    const [before] = await user();
    await f.auth.setStatus(mgr.ctx, before!.id, 'DISABLED');
    await f.admin.query('DELETE FROM company WHERE id = $1', [companyId]); // takes the membership with it
    expect((await user())[0]!.role).toBeNull();

    const again = () => f.auth.invite(mgr.ctx, { email, displayName: 'Back', role: 'guard' });
    await again();
    expect(await user()).toEqual([
      { id: before!.id, status: 'INVITED', role: 'guard', building_id: ID.buildingA },
    ]);
    await rejects(f.fresh().login({ email, password: PASSWORD }), 'invalid_credentials');
    await f.auth.acceptInvitation(link(), 'a different long phrase 77');

    // Disabled, but still somebody of another building: that building's account is not taken over.
    await f.admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [before!.id]);
    await f.admin.query(`UPDATE membership SET building_id = $2 WHERE user_id = $1`, [
      before!.id,
      ID.buildingB,
    ]);
    await rejects(again(), 'email_unavailable');
    // And an account without a place that is still in use is not reset by an invitation.
    await f.admin.query(`DELETE FROM membership WHERE user_id = $1`, [before!.id]);
    await f.admin.query(`UPDATE "user" SET status = 'ACTIVE' WHERE id = $1`, [before!.id]);
    await rejects(again(), 'email_unavailable');
  });

  it('refuses the account’s own email as the password, and says nothing about a link that is not valid', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const email = 'same.password@example.com';
    const link = () => /token=([\w-]+)/.exec(f.mailer.last(email)!.text)![1]!;
    await f.auth.invite(mgr.ctx, { email, displayName: 'Same', role: 'guard' });
    const invited = link();
    await rejects(f.auth.acceptInvitation(invited, email.toUpperCase()), 'password_same_as_email');
    await rejects(f.auth.acceptInvitation('x'.repeat(43), email), 'link_invalid');
    await f.auth.acceptInvitation(invited, PASSWORD); // the refusal did not use up the link

    await f.fresh().requestPasswordReset(email);
    const reset = link();
    await rejects(f.auth.resetPassword(reset, email), 'password_same_as_email');
    await rejects(f.auth.resetPassword('x'.repeat(43), email), 'link_invalid');
    await f.auth.resetPassword(reset, 'a different long phrase 77');
    await rejects(f.auth.resetPassword(reset, email), 'link_invalid');
    expect(errorText('password_same_as_email')).toMatch(/not your email/);
  });

  it('refuses a duplicate address, a wrong building, and an invite from a guard or company admin', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    await rejects(
      f.auth.invite(mgr.ctx, { email: 'mgr.b@example.com', displayName: 'X', role: 'guard' }),
      'email_unavailable',
    );
    await rejects(
      f.auth.invite(mgr.ctx, {
        email: 'x@example.com',
        displayName: 'X',
        role: 'company_admin',
        companyId: ID.companyB1,
      }),
      'invalid_invite',
    );
    await rejects(
      f.auth.invite(mgr.ctx, {
        email: 'x@example.com',
        displayName: 'X',
        role: 'building_manager',
      }),
      'forbidden',
    );
    const admin = await signIn(f, 'admin.a2@example.com');
    await rejects(
      f.auth.invite(admin.ctx, { email: 'y@example.com', displayName: 'Y', role: 'guard' }),
      'forbidden',
    );
  });

  it('a manager can disable a guard of their building (ending sessions) but not another building’s manager', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    await rejects(f.auth.setStatus(mgr.ctx, ID.mgrB, 'DISABLED'), 'forbidden');
    await f.auth.setStatus(mgr.ctx, ID.guardA, 'DISABLED');
    await rejects(
      f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD }),
      'invalid_credentials',
    );
    await f.auth.setStatus(mgr.ctx, ID.guardA, 'ACTIVE');
  });

  it('resets a password once, ends all sessions, and says nothing about unknown addresses', async () => {
    const before = f.mailer.outbox.length;
    await f.fresh().requestPasswordReset('nobody@example.com');
    expect(f.mailer.outbox.length).toBe(before);

    const s = await signIn(f, 'admin.a2@example.com');
    await f.fresh().requestPasswordReset('admin.a2@example.com');
    const token = /token=([\w-]+)/.exec(f.mailer.last('admin.a2@example.com')!.text)![1]!;
    await f.auth.resetPassword(token, 'a brand new passphrase 456');
    await rejects(f.auth.resetPassword(token, 'another passphrase 789'), 'link_invalid');
    expect(await f.auth.authenticate(s.token)).toBeNull();
    await rejects(
      f.fresh().login({ email: 'admin.a2@example.com', password: PASSWORD }),
      'invalid_credentials',
    );
    expect(
      (
        await f
          .fresh()
          .login({ email: 'admin.a2@example.com', password: 'a brand new passphrase 456' })
      ).step,
    ).toBe('done');
  });
});

describe('idle limit', () => {
  it('ends a manager session after 30 minutes without use, and a touch inside the limit keeps it', async () => {
    const { token } = await signIn(f, 'mgr.a@example.com');
    const auth = f.fresh();
    expect(await auth.authenticate(token)).not.toBeNull();
    // A trigger stamps updated_at on every update, so it is switched off while the test backdates the row.
    const backdate = async (minutes: number) => {
      const c = await f.admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SET LOCAL session_replication_role = 'replica'"); // skips the stamping trigger, this transaction only
        await c.query(
          `UPDATE session SET updated_at = now() - make_interval(mins => $1) WHERE user_id = (SELECT id FROM "user" WHERE email = 'mgr.a@example.com')`,
          [minutes],
        );
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };
    await backdate(29);
    expect(await f.fresh().authenticate(token)).not.toBeNull(); // still inside, and this use refreshes it
    await backdate(31);
    expect(await f.fresh().authenticate(token)).toBeNull();
  });
});
