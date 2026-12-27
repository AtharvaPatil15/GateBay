import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db, type LimitUse } from '@gatebay/db';
import { hashPassword } from '@gatebay/shared';
import { AuthService } from '../src/server/auth/service';
import { toTenant, type AuthContext } from '../src/server/auth/types';
import { loadConfig } from '../src/server/config';
import { FakeMailer } from '../src/server/mail';
import { ID, buildWorld, wipeWorld } from '../../../packages/db/test/world';

export { ID, toTenant };
export const PASSWORD = 'a long test passphrase 123';

export const env = (k: string): string => {
  const v = process.env[k];
  if (!v)
    throw new Error(`${k} is not set. Copy .env.example to .env and run npm run db:up first.`);
  return v;
};

export interface Fixture {
  admin: pg.Pool;
  db: Db;
  mailer: FakeMailer;
  auth: AuthService;
  config: ReturnType<typeof loadConfig>;
  /** A sign-in service, or a database handle, whose limits start from zero and are shared with nobody. */
  fresh(): AuthService;
  freshDb(): Db;
  close(): Promise<void>;
}

/** The same database, with every limit key moved aside, so earlier tests are not counted. */
function withOwnLimits(db: Db): Db {
  const tag = randomUUID();
  const own = (uses: LimitUse[]) => uses.map(([l, k]): LimitUse => [l, `${tag}:${k}`]);
  return {
    ...db,
    limits: {
      take: (...uses) => db.limits.take(...own(uses)),
      refund: (...uses) => db.limits.refund(...own(uses)),
      clear: (...uses) => db.limits.clear(...own(uses)),
    },
  };
}

/** The shared synthetic world with real password hashes. mgrA and adminA1 leave the demo sandbox, so they need the second step. */
export async function setup(): Promise<Fixture> {
  const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
  await buildWorld(admin);
  const hash = await hashPassword(PASSWORD);
  await admin.query(`UPDATE "user" SET password_hash = $1`, [hash]);
  await admin.query(`UPDATE "user" SET sandbox_id = NULL WHERE id = ANY($1)`, [
    [ID.mgrA, ID.adminA1],
  ]);
  const config = loadConfig({ ...process.env } as NodeJS.ProcessEnv);
  const db = createDb(env('DATABASE_URL_APP'), {
    poolMax: 4,
    limitSecret: randomUUID(), // each test file counts for itself, and so does each run
  });
  const mailer = new FakeMailer();
  const freshDb = () => withOwnLimits(db);
  const fresh = () => new AuthService({ db: freshDb(), config, mailer });
  return {
    admin,
    db,
    mailer,
    config,
    auth: fresh(),
    fresh,
    freshDb,
    async close() {
      await wipeWorld(admin);
      await admin.query('DELETE FROM rate_limit');
      await db.disconnect();
      await admin.end();
    },
  };
}

/** Signs in through the real flow (including the emailed code) and returns the caller's context. */
export async function signIn(
  f: Fixture,
  email: string,
  deviceKey?: string,
): Promise<{ token: string; ctx: AuthContext }> {
  const auth = f.fresh();
  let r = await auth.login({ email, password: PASSWORD, ...(deviceKey ? { deviceKey } : {}) });
  if (r.step === 'code') {
    const mail = f.mailer.last(email)!;
    const code = /code is (\d{6})/.exec(mail.text)![1]!;
    r = await auth.verifyCode({ challengeId: r.challengeId, code });
  }
  if (r.step !== 'done') throw new Error('sign-in did not finish');
  const ctx = await auth.authenticate(r.token);
  if (!ctx) throw new Error('session did not resolve');
  return { token: r.token, ctx };
}
