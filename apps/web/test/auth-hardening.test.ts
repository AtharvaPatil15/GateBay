import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppError } from '@gatebay/shared';
import { hashToken } from '@gatebay/shared';
import { ID, PASSWORD, setup, signIn, type Fixture } from './helpers';

/** Review findings on the sign-in service, each as an attack that must fail. */
let f: Fixture;
beforeAll(async () => {
  f = await setup();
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

describe('switching building cannot skip the second step', () => {
  it('needs a verified code for this session before moving into a manager role', async () => {
    // mgrA also manages building B (synthetic setup by the admin connection).
    await f.admin.query(
      `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'building_manager')`,
      [ID.mgrA, ID.buildingB],
    );

    const verified = await signIn(f, 'mgr.a@example.com');
    expect(verified.ctx.mfaPassed).toBe(true);
    await f.auth.switchBuilding(verified.ctx, ID.buildingB);
    expect((await f.auth.authenticate(verified.token))?.buildingId).toBe(ID.buildingB);

    // The same person, but a session that never passed the code.
    const bare = await signIn(f, 'mgr.a@example.com');
    await f.admin.query(`UPDATE session SET mfa_passed = false WHERE id = $1`, [
      bare.ctx.sessionId,
    ]);
    const ctx = (await f.auth.authenticate(bare.token))!;
    expect(ctx.mfaPassed).toBe(false);
    expect(await codeOf(f.auth.switchBuilding(ctx, ID.buildingB))).toBe('mfa_required');
    expect((await f.auth.authenticate(bare.token))?.buildingId).toBe(ID.buildingA);
  });

  it('a guard-device session never switches building', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const { key } = await f.auth.registerDevice(mgr.ctx, 'Gate phone');
    const guard = await signIn(f, 'guard.a@example.com', key);
    expect(await codeOf(f.auth.switchBuilding(guard.ctx, ID.buildingA))).toBe('forbidden');
  });

  it('only the web role’s two session columns can be changed, so mfa_passed cannot be set afterwards', async () => {
    const s = await signIn(f, 'mgr.a@example.com');
    await f.admin.query(`UPDATE session SET mfa_passed = false WHERE id = $1`, [s.ctx.sessionId]);
    const r = await f.db.withContext(
      { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' },
      (tx) =>
        tx.$executeRaw`UPDATE session SET mfa_passed = true WHERE id = ${s.ctx.sessionId}::uuid`.then(
          () => 'changed',
          () => 'denied',
        ),
    );
    expect(r).toBe('denied');
  });
});

describe('a guard device never gives more than the guard role', () => {
  it('a person who is also a manager cannot sign in on a device, and a device session resolves to guard anyway', async () => {
    await f.admin.query(
      `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'building_manager')`,
      [ID.guardA, ID.buildingA],
    );
    const mgr = await signIn(f, 'mgr.a@example.com');
    const { key, deviceId } = await f.auth.registerDevice(mgr.ctx, 'Gate phone 2');
    expect(
      await codeOf(
        f.fresh().login({ email: 'guard.a@example.com', password: PASSWORD, deviceKey: key }),
      ),
    ).toBe('invalid_credentials');

    // Even a device session created some other way is pinned to the guard role.
    await f.admin
      .query(`INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard')`, [
        ID.guardA,
        ID.buildingA,
      ])
      .catch(() => undefined);
    const token = 'x'.repeat(43);
    await f.admin.query(
      `INSERT INTO session (user_id, device_id, active_building_id, token_hash, expires_at) VALUES ($1,$2,$3,$4, now() + interval '1 hour')`,
      [ID.guardA, deviceId, ID.buildingA, hashToken(token)],
    );
    const ctx = await f.auth.authenticate(token);
    expect(ctx?.role).toBe('guard');
  });
});

describe('the sign-in limit holds under parallel guesses', () => {
  it('twenty guesses at once let exactly five reach the password check', async () => {
    const auth = f.fresh();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        codeOf(auth.login({ email: 'admin.a2@example.com', password: 'wrong wrong wrong' })),
      ),
    );
    expect(results.filter((c) => c === 'invalid_credentials')).toHaveLength(5);
    expect(results.filter((c) => c === 'too_many_attempts')).toHaveLength(15);
  });

  it('refunds the address counter after a success, so honest people are not locked out over time', async () => {
    const auth = f.fresh();
    for (let i = 0; i < 4; i++)
      await codeOf(auth.login({ email: 'admin.a1@example.com', password: 'wrong wrong wrong' }));
    const ok = await auth.login({ email: 'admin.a1@example.com', password: PASSWORD });
    expect(ok.step).toBe('code');
    for (let i = 0; i < 4; i++)
      expect(
        await codeOf(auth.login({ email: 'admin.a1@example.com', password: 'wrong wrong wrong' })),
      ).toBe('invalid_credentials');
  });
});

describe('a stranger cannot lock a person out', () => {
  const email = 'admin.a2@example.com';
  const wrong = (auth: ReturnType<Fixture['fresh']>, ip: string, who = email) =>
    codeOf(auth.login({ email: who, password: 'wrong wrong wrong', ip }));

  it('five failures from one client block that client only', async () => {
    const auth = f.fresh();
    for (let i = 0; i < 5; i++)
      expect(await wrong(auth, '198.51.100.1')).toBe('invalid_credentials');
    expect(await codeOf(auth.login({ email, password: PASSWORD, ip: '198.51.100.1' }))).toBe(
      'too_many_attempts',
    );
    expect((await auth.login({ email, password: PASSWORD, ip: '203.0.113.9' })).step).toBe('done');
    // The owner coming in from elsewhere does not lift the block on the guesser.
    expect(await wrong(auth, '198.51.100.1')).toBe('too_many_attempts');
  });

  it('a cap per email holds across many clients, the same for known and unknown emails', async () => {
    for (const who of [email, 'nobody@example.com']) {
      const auth = f.fresh();
      const results = await Promise.all(
        Array.from({ length: 60 }, (_, i) => wrong(auth, `198.51.100.${i % 20}`, who)),
      );
      expect(results.filter((c) => c === 'invalid_credentials')).toHaveLength(50);
      expect(results.filter((c) => c === 'too_many_attempts')).toHaveLength(10);
      expect(await wrong(auth, '203.0.113.9', who)).toBe('too_many_attempts');
    }
  });

  it('signing in does not give a guesser a fresh allowance', async () => {
    const auth = f.fresh();
    for (let i = 0; i < 49; i++) await wrong(auth, `198.51.100.${i % 20}`);
    expect((await auth.login({ email, password: PASSWORD, ip: '203.0.113.9' })).step).toBe('done');
    expect(await wrong(auth, '198.51.100.50')).toBe('invalid_credentials');
    expect(await wrong(auth, '198.51.100.51')).toBe('too_many_attempts');
  });
});

describe('one-time codes cannot be ground down with a known password', () => {
  it('allows five challenges per address even when every password is right', async () => {
    const auth = f.fresh();
    for (let i = 0; i < 5; i++)
      expect((await auth.login({ email: 'admin.a1@example.com', password: PASSWORD })).step).toBe(
        'code',
      );
    expect(await codeOf(auth.login({ email: 'admin.a1@example.com', password: PASSWORD }))).toBe(
      'too_many_attempts',
    );
  });
});
