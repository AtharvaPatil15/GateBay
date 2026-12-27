import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '@gatebay/db';
import type { AppError } from '@gatebay/shared';
import { AuthService, type LoginResult } from '../src/server/auth/service';
import { DemoService, POW_BITS } from '../src/server/demo';
import type { Mailer } from '../src/server/mail';
import { RequestService } from '../src/server/requests';
import { ID, PASSWORD, env, setup, signIn, type Fixture } from './helpers';

/** Limits that all web processes share (known issues 12, 42, 47), and the way past a lockout for the owner (61). */
const OWNER = 'admin.a2@example.com'; // signs in with a password alone
const MANAGER = 'mgr.a@example.com'; // needs an emailed code as well
const HOME = '203.0.113.9';
const NEW_PASSWORD = 'a brand new passphrase 456';

let f: Fixture;
let auth: AuthService;
beforeAll(async () => {
  f = await setup();
});
beforeEach(() => {
  auth = f.fresh();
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
const wrong = (ip: string, email = OWNER, a = auth) =>
  codeOf(a.login({ email, password: 'wrong wrong wrong', ip }));
/** Fifty wrong passwords from ten addresses: the cap for one email. */
const attack = async (email = OWNER, a = auth, net = '198.51.100') => {
  const out = await Promise.all(
    Array.from({ length: 50 }, (_, i) => wrong(`${net}.${i % 10}`, email, a)),
  );
  expect(out.every((c) => c === 'invalid_credentials')).toBe(true);
  expect(await wrong(`${net}.77`, email, a)).toBe('too_many_attempts');
};
const cookieOf = (r: LoginResult): string => {
  if (r.step !== 'done') throw new Error('sign-in did not finish');
  return r.knownDevice.value;
};
const emailed = (what: RegExp, email: string) => what.exec(f.mailer.last(email)!.text)![1]!;
const known = async (email = OWNER, password = PASSWORD) => {
  const r = await auth.login({ email, password, ip: HOME });
  if (r.step === 'done') return cookieOf(r);
  const code = emailed(/code is (\d{6})/, email);
  return cookieOf(await auth.verifyCode({ challengeId: r.challengeId, code, ip: HOME }));
};
const setPassword = async (email: string, password: string, client = {}) => {
  await auth.requestPasswordReset(email, HOME);
  return auth.resetPassword(emailed(/token=([\w-]+)/, email), password, client);
};

describe('several web processes', () => {
  const secret = randomUUID();
  const process = (): { db: Db; auth: AuthService } => {
    const db = createDb(env('DATABASE_URL_APP'), { poolMax: 4, limitSecret: secret });
    return { db, auth: new AuthService({ db, config: f.config, mailer: f.mailer }) };
  };

  it('share one sign-in limit, also in parallel, and a restart keeps it', async () => {
    const [a, b] = [process(), process()];
    const out = await Promise.all(
      Array.from({ length: 20 }, (_, i) => wrong(HOME, OWNER, (i % 2 ? a : b).auth)),
    );
    expect(out.filter((c) => c === 'invalid_credentials')).toHaveLength(5);
    expect(out.filter((c) => c === 'too_many_attempts')).toHaveLength(15);
    await Promise.all([a.db.disconnect(), b.db.disconnect()]);

    const again = process();
    expect(await codeOf(again.auth.login({ email: OWNER, password: PASSWORD, ip: HOME }))).toBe(
      'too_many_attempts',
    );
    await again.db.disconnect();
  });

  it('accept a solved demo challenge once between them, and not again after a restart', async () => {
    const [a, b] = [process(), process()];
    const demo = (p: { db: Db; auth: AuthService }) =>
      new DemoService(p.db, p.auth, { ...f.config, DEMO_MODE: 'true' });
    const { challenge } = demo(a).challenge();
    let nonce = 0;
    const solved = () =>
      createHash('sha256').update(`${challenge}:${nonce}`).digest().readUInt32BE(0) >>>
        (32 - POW_BITS) ===
      0;
    while (!solved()) nonce++;
    const entry = { challenge, nonce: String(nonce), ip: '198.51.100.200' };
    const out = await Promise.all([a, b, a, b].map((p) => codeOf(demo(p).start(entry))));
    expect(out.filter((c) => c === undefined)).toHaveLength(1);
    expect(out.filter((c) => c === 'demo_check_failed')).toHaveLength(3);
    await Promise.all([a.db.disconnect(), b.db.disconnect()]);

    const again = process();
    expect(await codeOf(demo(again).start(entry))).toBe('demo_check_failed');
    await again.db.disconnect();
  });

  it('refuse a sign-in when attempts cannot be counted, even with the right password', async () => {
    const broken: Db = {
      ...f.db,
      limits: { ...f.db.limits, take: () => Promise.reject(new Error('database down')) },
    };
    const a = new AuthService({ db: broken, config: f.config, mailer: f.mailer });
    await expect(a.login({ email: OWNER, password: PASSWORD })).rejects.toThrow('database down');
    await expect(a.verifyCode({ challengeId: randomUUID(), code: '123456' })).rejects.toThrow(
      'database down',
    );
  });
});

describe('a known device during an attack from ten addresses (known issue 61)', () => {
  it('lets the owner in, while a browser without the cookie stays out', async () => {
    const knownDevice = await known();
    await attack();
    expect(await codeOf(auth.login({ email: OWNER, password: PASSWORD, ip: HOME }))).toBe(
      'too_many_attempts',
    );
    const r = await auth.login({ email: OWNER, password: PASSWORD, ip: HOME, knownDevice });
    expect(r.step).toBe('done');
    // the owner's success gave the attacker nothing
    expect(await wrong('198.51.100.78')).toBe('too_many_attempts');
  });

  it('is not held up by a full count on its own address either, through the code step', async () => {
    const knownDevice = await known(MANAGER);
    for (let i = 0; i < 30; i++) await wrong(HOME, `nobody${i}@example.com`);
    expect(await wrong(HOME, 'nobody@example.com')).toBe('too_many_attempts');
    const r = await auth.login({ email: MANAGER, password: PASSWORD, ip: HOME, knownDevice });
    if (r.step !== 'code') throw new Error('a known device must not skip the code');
    const code = emailed(/code is (\d{6})/, MANAGER);
    const [bare] = r.challengeId.split('.');
    for (const challengeId of [bare!, `${bare}.${'0'.repeat(64)}`])
      expect(await codeOf(auth.verifyCode({ challengeId, code, ip: HOME }))).toBe(
        'too_many_attempts',
      );
    expect((await auth.verifyCode({ challengeId: r.challengeId, code, ip: HOME })).step).toBe(
      'done',
    );
  });

  it('has five attempts of its own, also in parallel, and they do not count against anyone else', async () => {
    const knownDevice = await known();
    const out = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        codeOf(
          auth.login({
            email: OWNER,
            password: 'wrong wrong wrong',
            ip: `192.0.2.${i}`,
            knownDevice,
          }),
        ),
      ),
    );
    expect(out.filter((c) => c === 'invalid_credentials')).toHaveLength(5);
    expect(out.filter((c) => c === 'too_many_attempts')).toHaveLength(7);
    await attack(); // all fifty of the email-wide count were still there
  });

  it('several people on one tablet each keep their own mark', async () => {
    const first = await known();
    const r = await auth.login({
      email: 'mgr.b@example.com',
      password: PASSWORD,
      ip: HOME,
      knownDevice: first,
    });
    const both = cookieOf(r);
    await attack();
    await attack('mgr.b@example.com');
    for (const email of [OWNER, 'mgr.b@example.com'])
      expect(
        (await auth.login({ email, password: PASSWORD, ip: HOME, knownDevice: both })).step,
      ).toBe('done');
  });
});

describe('what the cookie does not do', () => {
  const tryWith = (knownDevice: string, email = OWNER, a = auth) =>
    codeOf(a.login({ email, password: PASSWORD, ip: HOME, knownDevice }));

  it('signs nobody in and never replaces the password', async () => {
    const knownDevice = await known();
    expect(await auth.authenticate(knownDevice)).toBeNull();
    expect(
      await codeOf(auth.login({ email: OWNER, password: 'wrong wrong wrong', knownDevice })),
    ).toBe('invalid_credentials');
  });

  it('gets nothing when forged, changed, made for someone else, or expired', async () => {
    const mine = await known();
    const foreign = await known('mgr.b@example.com');
    const [exp, id, tag, sig] = mine.split('.');
    await attack();
    const flip = (s: string) => (s[0] === '1' ? '2' : '1') + s.slice(1);
    for (const bad of [
      foreign,
      `${Number(exp) + 86_400_000}.${id}.${tag}.${sig}`,
      `${exp}.${flip(id!)}.${tag}.${sig}`,
      `${exp}.${id}.${flip(tag!)}.${sig}`,
      `${exp}.${id}.${tag}.${flip(sig!)}`,
      `${exp}.${id}.${tag}`,
      'x'.repeat(5000),
      '~~~',
    ])
      expect(await tryWith(bad)).toBe('too_many_attempts');
    const later = new AuthService({
      db: f.freshDb(),
      config: f.config,
      mailer: f.mailer,
      now: () => new Date(Date.now() + 91 * 86_400_000),
    });
    await attack(OWNER, later);
    expect(await tryWith(mine, OWNER, later)).toBe('too_many_attempts');
    expect(await tryWith(mine)).toBeUndefined(); // the real one, today, still works
  });

  it('looks the same for a known and an unknown email', async () => {
    const foreign = await known('mgr.b@example.com');
    for (const email of [OWNER, 'nobody@example.com']) {
      const seen: (string | undefined)[] = [];
      for (let i = 0; i < 6; i++)
        seen.push(
          await codeOf(
            auth.login({
              email,
              password: 'wrong wrong wrong',
              ip: '192.0.2.50',
              knownDevice: foreign,
            }),
          ),
        );
      expect(seen).toEqual([...Array<string>(5).fill('invalid_credentials'), 'too_many_attempts']);
    }
  });
});

describe('a password reset is the way back in on a new browser', () => {
  it('works during an attack, ends older marks, and hands a guesser one fresh allowance', async () => {
    const old = await known();
    await attack();
    const fresh = await setPassword(OWNER, NEW_PASSWORD, { ip: HOME });
    try {
      // the addresses that already guessed stay blocked; ten new ones get the one fresh allowance and no more
      expect(await wrong('198.51.100.0')).toBe('too_many_attempts');
      await attack(OWNER, auth, '192.0.2');
      const login = (knownDevice?: string) =>
        codeOf(
          auth.login({
            email: OWNER,
            password: NEW_PASSWORD,
            ip: HOME,
            ...(knownDevice ? { knownDevice } : {}),
          }),
        );
      expect(await login()).toBe('too_many_attempts');
      expect(await login(old)).toBe('too_many_attempts');
      expect(await login(fresh.value)).toBeUndefined();
    } finally {
      await setPassword(OWNER, PASSWORD);
    }
  });

  it('the owner’s link still works after a stranger used up every request for that email', async () => {
    await auth.requestPasswordReset(OWNER, HOME);
    const mine = emailed(/token=([\w-]+)/, OWNER);
    const count = () => f.mailer.outbox.filter((m) => m.to === OWNER).length;
    const before = count();
    for (let i = 0; i < 20; i++) await auth.requestPasswordReset(OWNER, `198.51.100.${i}`);
    expect(count() - before).toBe(9); // ten for each email, the owner's own among them
    const last = emailed(/token=([\w-]+)/, OWNER);
    await auth.resetPassword(mine, PASSWORD, { ip: HOME });
    // and it ended the links the stranger had asked for
    expect(await codeOf(auth.resetPassword(last, PASSWORD, { ip: HOME }))).toBe('link_invalid');
  });

  it('gives no allowance for asking, or for a link that is wrong or already used', async () => {
    await attack();
    await auth.requestPasswordReset(OWNER, HOME);
    const token = emailed(/token=([\w-]+)/, OWNER);
    expect(await codeOf(auth.resetPassword('x'.repeat(43), NEW_PASSWORD, { ip: HOME }))).toBe(
      'link_invalid',
    );
    expect(await wrong('198.51.100.90')).toBe('too_many_attempts');
    await auth.resetPassword(token, PASSWORD, { ip: HOME });
    await attack(OWNER, auth, '192.0.2');
    expect(await codeOf(auth.resetPassword(token, PASSWORD, { ip: HOME }))).toBe('link_invalid');
    expect(await wrong('198.51.100.90')).toBe('too_many_attempts');
  });

  it('works without a trusted address, where five wrong passwords block the email for everyone', async () => {
    for (let i = 0; i < 5; i++)
      await codeOf(auth.login({ email: OWNER, password: 'wrong wrong wrong' }));
    expect(await codeOf(auth.login({ email: OWNER, password: PASSWORD }))).toBe(
      'too_many_attempts',
    );
    await setPassword(OWNER, PASSWORD);
    expect((await auth.login({ email: OWNER, password: PASSWORD })).step).toBe('done');
  });
});

describe('an invited person', () => {
  it('gets in although the email was attacked before the invitation was accepted', async () => {
    const email = 'invited.early@example.com';
    const mgr = await signIn(f, MANAGER);
    await auth.invite(mgr.ctx, {
      email,
      displayName: 'Invited Early',
      role: 'company_admin',
      companyId: ID.companyA1,
    });
    await attack(email);
    const mark = await auth.acceptInvitation(emailed(/token=([\w-]+)/, email), PASSWORD);
    const login = (knownDevice?: string) =>
      auth.login({ email, password: PASSWORD, ip: HOME, ...(knownDevice ? { knownDevice } : {}) });
    expect(await codeOf(login())).toBe('too_many_attempts');
    expect((await login(mark.value)).step).toBe('code');
    // accepting did not reopen the email for anyone else
    expect(await wrong('192.0.2.1', email)).toBe('too_many_attempts');
  });
});

describe('one address cannot work through a list of emails', () => {
  const rows = async () =>
    (await f.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM rate_limit')).rows[0]!.n;
  /** Counts how often a link is really made. */
  const counting = () => {
    const db = f.freshDb();
    let asked = 0;
    const seen: Db = {
      ...db,
      anonymous: {
        ...db.anonymous,
        createPasswordReset: (...a) => {
          asked++;
          return db.anonymous.createPasswordReset(...a);
        },
      },
    };
    return {
      a: new AuthService({ db: seen, config: f.config, mailer: f.mailer }),
      asked: () => asked,
    };
  };

  it('resets: 30 for each address, also in parallel, and the table stops growing', async () => {
    const { a, asked } = counting();
    const before = await rows();
    const ask = (i: number, ip: string) => a.requestPasswordReset(`x${i}@example.com`, ip);
    await Promise.all(Array.from({ length: 200 }, (_, i) => ask(i, HOME)));
    expect(asked()).toBe(30);
    // three counters for each of the thirty (one of them gone a second later), and one for the address
    expect((await rows()) - before).toBe(91);
    // the answer is the same as before the limit, for somebody with an account too, but no message goes out
    const sent = f.mailer.outbox.length;
    await expect(a.requestPasswordReset(OWNER, HOME)).resolves.toBeUndefined();
    expect(f.mailer.outbox.length).toBe(sent);
    // somebody else is not held up, and a refused request did not use up the owner's own count
    await a.requestPasswordReset(OWNER, '198.51.100.4');
    expect(f.mailer.outbox.length).toBe(sent + 1);
  });

  it('resets: an IPv6 network is one address, and without an address there is a shared ceiling', async () => {
    const v6 = counting();
    for (let i = 0; i < 35; i++)
      await v6.a.requestPasswordReset(`x${i}@example.com`, `2001:db8:1:1::${i + 1}`);
    expect(v6.asked()).toBe(30);
    const none = counting();
    await Promise.all(
      Array.from({ length: 320 }, (_, i) => none.a.requestPasswordReset(`y${i}@example.com`)),
    );
    expect(none.asked()).toBe(300);
  });

  it('sign-in: the table stops growing with the thirtieth email', async () => {
    const before = await rows();
    const out = await Promise.all(
      Array.from({ length: 60 }, (_, i) => wrong(HOME, `nobody${i}@example.com`)),
    );
    expect(out.filter((c) => c === 'invalid_credentials')).toHaveLength(30);
    expect((await rows()) - before).toBe(91);
  });

  it('demo: solved challenges count for each address before they are remembered', async () => {
    const demo = new DemoService(f.freshDb(), auth, {
      ...f.config,
      DEMO_MODE: 'true',
      DEMO_PER_BUCKET: 1,
      DEMO_PER_BUCKET_HOUR: 1,
    });
    // One challenge solved once and sent again: only the counting before "used already?" can stop it.
    const { challenge } = demo.challenge();
    let nonce = 0;
    while (
      createHash('sha256').update(`${challenge}:${nonce}`).digest().readUInt32BE(0) >>>
      (32 - POW_BITS)
    )
      nonce++;
    const go = (ip: string) => codeOf(demo.start({ challenge, nonce: String(nonce), ip }));
    const before = await rows();
    for (let i = 0; i < 30; i++) await go(HOME);
    expect(await go(HOME)).toBe('demo_limit');
    // the address, the challenge, and the request the one started demo asks for: the refused tries add nothing
    expect((await rows()) - before).toBe(3);
    expect(await go('198.51.100.201')).toBe('demo_check_failed');
  });

  it('a link that is not valid costs no password hashing', async () => {
    const db = f.freshDb();
    const reached = vi.fn(() => Promise.resolve(null));
    const a = new AuthService({
      db: {
        ...db,
        anonymous: { ...db.anonymous, resetPassword: reached, acceptInvitation: reached },
      },
      config: f.config,
      mailer: f.mailer,
    });
    expect(await codeOf(a.resetPassword('x'.repeat(43), NEW_PASSWORD))).toBe('link_invalid');
    expect(await codeOf(a.acceptInvitation('x'.repeat(43), NEW_PASSWORD))).toBe('link_invalid');
    expect(reached).not.toHaveBeenCalled(); // hashing comes right before it
  });
});

describe('IPv6 addresses count by /64', () => {
  const NET = '2001:db8:1:1:';
  const inNet = (i: number) => `${NET}:${(i + 1).toString(16)}`;

  it('for sign-in, per email and per address', async () => {
    for (let i = 0; i < 5; i++) expect(await wrong(inNet(i))).toBe('invalid_credentials');
    expect(await wrong(inNet(9))).toBe('too_many_attempts');
    expect(await wrong('2001:db8:1:2::1')).toBe('invalid_credentials');
    for (let i = 0; i < 25; i++) await wrong(inNet(i), `nobody${i}@example.com`);
    expect(await wrong(inNet(40), 'nobody@example.com')).toBe('too_many_attempts');
    expect(
      await codeOf(auth.verifyCode({ challengeId: randomUUID(), code: '123456', ip: inNet(41) })),
    ).toBe('too_many_attempts');
  });

  it('for reset requests', async () => {
    const sent = () => f.mailer.outbox.filter((m) => m.to === OWNER).length;
    const before = sent();
    for (let i = 0; i < 7; i++) await auth.requestPasswordReset(OWNER, inNet(i));
    expect(sent() - before).toBe(5);
    await auth.requestPasswordReset(OWNER, '2001:db8:1:2::1');
    expect(sent() - before).toBe(6);
  });

  it('for approval links', async () => {
    const requests = new RequestService(f.freshDb(), 'http://localhost:3000');
    const guess = (ip: string) => codeOf(requests.decideWithToken('x'.repeat(43), true, ip));
    for (let i = 0; i < 30; i++) expect(await guess(inNet(i))).toBe('not_found');
    expect(await guess(inNet(50))).toBe('too_many_attempts');
    expect(await guess('2001:db8:1:2::1')).toBe('not_found');
  });
});

describe('asking for a reset, or guessing, does not show who has an account', () => {
  const withMailer = (send: Mailer['send']) =>
    new AuthService({
      db: f.freshDb(),
      config: f.config,
      mailer: { send },
    });

  it('answers without waiting for a slow mail server', async () => {
    let sent: () => void = () => undefined;
    const send = vi.fn(() => new Promise<void>((resolve) => (sent = resolve)));
    const a = withMailer(send);
    // the send never finishes before this resolves: a service that waited for it would hang here
    await expect(a.requestPasswordReset(OWNER, HOME)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    await expect(a.requestPasswordReset('nobody@example.com', HOME)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    sent();
  });

  it('answers the same when the mail server fails, and logs no address', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const send of [
        () => Promise.reject(new Error(`550 no such user ${OWNER}`)),
        () => {
          throw new Error(`550 no such user ${OWNER}`);
        },
      ])
        await expect(withMailer(send).requestPasswordReset(OWNER, HOME)).resolves.toBeUndefined();
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
      expect(JSON.stringify(log.mock.calls)).not.toContain(OWNER);
    } finally {
      log.mockRestore();
    }
  });

  it('a wrong password costs one transaction with one write, known email or not', async () => {
    const steps = async (email: string) => {
      const db = f.freshDb();
      let transactions = 0;
      const counted: Db = {
        ...db,
        withContext: (ctx, fn) => {
          transactions++;
          return db.withContext(ctx, fn);
        },
      };
      const written = async () =>
        (
          await f.admin.query<{ n: number }>(
            'SELECT (SELECT count(*) FROM audit_log)::int + (SELECT count(*) FROM rate_limit)::int AS n',
          )
        ).rows[0]!.n;
      const before = await written();
      const a = new AuthService({ db: counted, config: f.config, mailer: f.mailer });
      expect(await wrong(HOME, email, a)).toBe('invalid_credentials');
      return { transactions, rows: (await written()) - before };
    };
    const known = await steps(OWNER);
    expect(known).toEqual({ transactions: 1, rows: 4 }); // three counters and the record of the failure
    expect(await steps('nobody@example.com')).toEqual(known);
  });
});
