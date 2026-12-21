import pg from 'pg';
import { createDb, type Db } from '@gatebay/db';
import { hashPassword } from '@gatebay/shared';
import { AuthService } from '../src/server/auth/service';
import { toTenant, type AuthContext } from '../src/server/auth/types';
import { loadConfig } from '../src/server/config';
import { FakeMailer } from '../src/server/mail';
import { MemoryThrottle } from '../src/server/throttle';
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
  fresh(): AuthService;
  close(): Promise<void>;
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
  const db = createDb(env('DATABASE_URL_APP'), { poolMax: 4 });
  const mailer = new FakeMailer();
  const fresh = () =>
    new AuthService({
      db,
      config,
      mailer,
      byEmail: new MemoryThrottle(5),
      byIp: new MemoryThrottle(30),
    });
  return {
    admin,
    db,
    mailer,
    config,
    auth: fresh(),
    fresh,
    async close() {
      await wipeWorld(admin);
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
