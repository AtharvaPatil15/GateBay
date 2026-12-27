import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@gatebay/db';
import { hashPassword, hashToken, newToken, type AppError } from '@gatebay/shared';
import { AuthService, type LoginResult } from '../src/server/auth/service';
import { ID, PASSWORD, setup, signIn, toTenant, type Fixture } from './helpers';

/** A sign-in that is under way when the account changes: it must not survive the change. */
const MANAGER = 'mgr.a@example.com'; // password and code
const COMPANY = 'admin.a1@example.com'; // password and code, managed by MANAGER
const DEMO = 'admin.a2@example.com'; // password alone
const HOME = '203.0.113.9';
const NEW_PASSWORD = 'a completely new passphrase 9';

let f: Fixture;
let auth: AuthService;
let oldHash: string;
let newHash: string;
beforeAll(async () => {
  f = await setup();
  oldHash = await hashPassword(PASSWORD);
  newHash = await hashPassword(NEW_PASSWORD);
});
beforeEach(async () => {
  auth = f.fresh();
  await f.admin.query(`UPDATE "user" SET password_hash = $1, status = 'ACTIVE'`, [oldHash]);
  await f.admin.query('DELETE FROM session');
  await f.admin.query(
    `UPDATE membership SET role = 'company_admin', company_id = $2 WHERE user_id = $1`,
    [ID.adminA1, ID.companyA1],
  );
});
afterAll(async () => {
  await f.close();
});

const codeOf = async (p: Promise<unknown>) =>
  (
    (await p.then(
      () => null,
      (e: unknown) => e,
    )) as AppError | null
  )?.code;
const emailed = (what: RegExp, email: string) => what.exec(f.mailer.last(email)!.text)![1]!;
const openStep = async (email: string, a = auth, password = PASSWORD) => {
  const r: LoginResult = await a.login({ email, password, ip: HOME });
  if (r.step !== 'code') throw new Error('expected the code step');
  return { challengeId: r.challengeId, code: emailed(/code is (\d{6})/, email), ip: HOME };
};
/** Sets NEW_PASSWORD the way the reset page does. */
const reset = async (email: string) => {
  const token = newToken();
  await f.db.anonymous.createPasswordReset(
    email,
    hashToken(token),
    new Date(Date.now() + 3600_000),
  );
  expect(await f.db.anonymous.resetPassword(hashToken(token), newHash)).not.toBeNull();
};
const liveSessions = async (userId: string) =>
  (
    await f.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM session WHERE user_id = $1 AND revoked_at IS NULL AND created_at > now() - interval '1 minute'`,
      [userId],
    )
  ).rows[0]!.n;
/** A service in which `then` happens right after the account was looked up, before anything is written. */
const interrupted = (then: () => Promise<unknown>) => {
  const db = f.freshDb();
  const slow: Db = {
    ...db,
    anonymous: {
      ...db.anonymous,
      authLookupUser: async (email) => {
        const user = await db.anonymous.authLookupUser(email);
        await then();
        return user;
      },
    },
  };
  return new AuthService({ db: slow, config: f.config, mailer: f.mailer });
};

describe('a code step that was opened before', () => {
  it('a password reset cannot be finished after it, and gives no known-device mark', async () => {
    const step = await openStep(MANAGER);
    await auth.requestPasswordReset(MANAGER, HOME);
    await auth.resetPassword(emailed(/token=([\w-]+)/, MANAGER), NEW_PASSWORD, { ip: HOME });
    expect(await codeOf(auth.verifyCode(step))).toBe('code_expired');
    expect(await liveSessions(ID.mgrA)).toBe(0);
    // the new password opens a step of its own
    const next = await openStep(MANAGER, auth, NEW_PASSWORD);
    expect((await auth.verifyCode(next)).step).toBe('done');
  });

  it('the person was disabled cannot be finished, also when they are enabled again', async () => {
    const mgr = await signIn(f, MANAGER);
    const step = await openStep(COMPANY);
    await auth.setStatus(mgr.ctx, ID.adminA1, 'DISABLED');
    expect(await codeOf(auth.verifyCode(step))).toBe('code_expired');
    const second = await f.admin.query(
      `SELECT count(*)::int AS n FROM otp_challenge WHERE user_id = $1 AND used_at IS NULL AND code_hash <> 'x'`,
      [ID.adminA1],
    );
    expect(second.rows[0].n).toBe(0);
    await auth.setStatus(mgr.ctx, ID.adminA1, 'ACTIVE');
    expect(await codeOf(auth.verifyCode(step))).toBe('code_expired');
  });

  it('the account was invited again cannot be finished', async () => {
    const step = await openStep(COMPANY);
    // `invite_user` reuses the account like this. Written out, because the rule must hold whoever does it.
    await f.admin.query(
      `UPDATE "user" SET status = 'INVITED', password_hash = NULL WHERE id = $1`,
      [ID.adminA1],
    );
    await f.admin.query(`UPDATE "user" SET status = 'ACTIVE', password_hash = $2 WHERE id = $1`, [
      ID.adminA1,
      newHash,
    ]);
    expect(await codeOf(auth.verifyCode(step))).toBe('code_expired');
  });

  it('a company admin became a guard does not open a guard session without a tablet', async () => {
    const mgr = await signIn(f, MANAGER);
    const step = await openStep(COMPANY);
    await auth.changeMember(
      mgr.ctx,
      ID.adminA1,
      { role: 'company_admin', companyId: ID.companyA1 },
      { role: 'guard', companyId: null },
    );
    expect(await codeOf(auth.verifyCode(step))).toBe('code_expired');
    expect(await liveSessions(ID.adminA1)).toBe(0);
  });
});

describe('a change between the account lookup and the session', () => {
  const disable = async (id: string) => {
    await f.db.withContext(
      { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' },
      (tx) => tx.$queryRaw`SELECT set_user_status(${id}::uuid, 'DISABLED')`,
    );
  };

  it('a reset leaves no session: password alone', async () => {
    const a = interrupted(() => reset(DEMO));
    expect(await codeOf(a.login({ email: DEMO, password: PASSWORD, ip: HOME }))).toBe(
      'invalid_credentials',
    );
    expect(await liveSessions(ID.adminA2)).toBe(0);
  });

  it('a reset leaves no session: after the code', async () => {
    const step = await openStep(MANAGER);
    const a = interrupted(() => reset(MANAGER));
    expect(await codeOf(a.verifyCode(step))).toBe('code_expired');
    expect(await liveSessions(ID.mgrA)).toBe(0);
  });

  it('a reset between the code check and the lookup leaves no session for the new password', async () => {
    const step = await openStep(MANAGER);
    const db = f.freshDb();
    const slow: Db = {
      ...db,
      anonymous: {
        ...db.anonymous,
        otpAttempt: async (id, hash) => {
          const r = await db.anonymous.otpAttempt(id, hash);
          await reset(MANAGER);
          return r;
        },
      },
    };
    const a = new AuthService({ db: slow, config: f.config, mailer: f.mailer });
    expect(await codeOf(a.verifyCode(step))).toBe('code_expired');
    expect(await liveSessions(ID.mgrA)).toBe(0);
  });

  it('a reset leaves no open code step, and no code is sent', async () => {
    const sent = f.mailer.outbox.length;
    const a = interrupted(() => reset(MANAGER));
    expect(await codeOf(a.login({ email: MANAGER, password: PASSWORD, ip: HOME }))).toBe(
      'invalid_credentials',
    );
    expect(f.mailer.outbox.length).toBe(sent);
  });

  it('disabling the person leaves no session', async () => {
    const a = interrupted(() => disable(ID.adminA2));
    expect(await codeOf(a.login({ email: DEMO, password: PASSWORD, ip: HOME }))).toBe(
      'invalid_credentials',
    );
    expect(await liveSessions(ID.adminA2)).toBe(0);
  });

  it('revoking the tablet leaves no session on it', async () => {
    const mgr = await signIn(f, MANAGER);
    const { deviceId } = await auth.registerDevice(mgr.ctx, 'Race phone');
    await auth.revokeDevice(mgr.ctx, deviceId);
    const direct = await f.db.withContext(
      { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' },
      (tx) => tx.$queryRaw<{ ok: boolean }[]>`
        SELECT session_open(${oldHash}, 'guard', ${ID.buildingA}::uuid, ${deviceId}::uuid, false, ${hashToken(newToken())},
                            now() + interval '1 hour', NULL) AS ok`,
    );
    expect(direct[0]!.ok).toBe(false);
  });

  it('a reset that is still being written makes the sign-in wait, and then refuses it', async () => {
    const c = await f.admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`UPDATE "user" SET password_hash = $2 WHERE id = $1`, [ID.adminA2, newHash]);
      let answered = false;
      const p = codeOf(auth.login({ email: DEMO, password: PASSWORD, ip: HOME })).finally(
        () => (answered = true),
      );
      // the sign-in reached the lock, not just the slow password check
      for (let i = 0; i < 200; i++) {
        const { rows } = await f.admin.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows.length > 0 || answered) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(answered).toBe(false);
      await c.query('COMMIT');
      expect(await p).toBe('invalid_credentials');
      expect(await liveSessions(ID.adminA2)).toBe(0);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('the web role has no other way to open a session or a code step', () => {
  it('cannot write the rows itself, or reopen a closed code', async () => {
    const s = await signIn(f, MANAGER);
    const tryIt = (sql: string) =>
      f.db
        .withContext(toTenant(s.ctx), (tx) => tx.$executeRawUnsafe(sql))
        .then(
          () => 'done',
          () => 'denied',
        );
    for (const sql of [
      `INSERT INTO session (user_id, token_hash, expires_at) VALUES ('${ID.mgrA}', 'h', now() + interval '1 hour')`,
      `INSERT INTO otp_challenge (user_id, code_hash, expires_at) VALUES ('${ID.mgrA}', 'h', now() + interval '1 hour')`,
      `UPDATE otp_challenge SET used_at = NULL`,
      `UPDATE otp_challenge SET attempts = 0`,
    ])
      expect(await tryIt(sql), sql).toBe('denied');
  });

  it('gets nothing for a wrong hash, no hash, another role or another building', async () => {
    const open = async (
      hash: string | null,
      role = 'building_manager',
      building: string = ID.buildingA,
    ) =>
      (
        await f.db.withContext({ userId: ID.mgrA }, (tx) =>
          tx.$queryRawUnsafe<{ ok: boolean }[]>(
            `SELECT session_open($1, $2::membership_role, $3::uuid, NULL, true, $4, now() + interval '1 hour', NULL) AS ok`,
            hash,
            role,
            building,
            hashToken(newToken()),
          ),
        )
      )[0]!.ok;
    expect(await open('wrong')).toBe(false);
    expect(await open(null)).toBe(false);
    expect(await open(oldHash, 'guard')).toBe(false);
    expect(await open(oldHash, 'building_manager', ID.buildingB)).toBe(false);
    expect(await open(oldHash)).toBe(true);
    // a real account without a password (still invited, say) has nothing to sign in with
    await f.admin.query(`UPDATE "user" SET password_hash = NULL WHERE id = $1`, [ID.mgrA]);
    expect(await open(null)).toBe(false);
  });
});
