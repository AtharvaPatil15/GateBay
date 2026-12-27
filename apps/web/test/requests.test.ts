import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError, hashToken } from '@gatebay/shared';
import { GateService } from '../src/server/gate';
import { errorText } from '../src/server/messages';
import { PassService, codeFor } from '../src/server/passes';
import { RequestService } from '../src/server/requests';
import { createDb, escalateAndExpire } from '@gatebay/db';
import { ID, env, setup, signIn, type Fixture } from './helpers';
import type { AuthContext } from '../src/server/auth/types';

const worker = createDb(env('DATABASE_URL_WORKER'), { poolMax: 2 });
let f: Fixture;
let requests: RequestService;
let passes: PassService;
let gate: GateService;
let guard: AuthContext;
let mgr: AuthContext;
let ca1: AuthContext;
let ca2: AuthContext;
let n = 0;
const plate = () => `MH12RS${String(1000 + n++)}`;

const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};

/** The raw token a recipient was sent, read back from the queued email (the demo outbox). */
async function tokenFor(requestId: string, userId: string): Promise<string> {
  const r = await f.admin.query(
    `SELECT body_rendered FROM notification WHERE access_request_id=$1 AND user_id=$2 AND channel='EMAIL' ORDER BY created_at DESC LIMIT 1`,
    [requestId, userId],
  );
  return /\/r\/([A-Za-z0-9_-]+)/.exec(r.rows[0].body_rendered)![1]!;
}

beforeAll(async () => {
  f = await setup();
  requests = new RequestService(f.db, 'http://localhost:3000');
  passes = new PassService(f.db, f.config.APP_SECRET, 'http://localhost:3000');
  gate = new GateService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  const dev = await f.auth.registerDevice(mgr, 'Test gate phone');
  guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  ca1 = (await signIn(f, 'admin.a1@example.com')).ctx;
  ca2 = (await signIn(f, 'admin.a2@example.com')).ctx;
  await f.admin.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
  await f.admin.query(`UPDATE building_occupancy SET inside_total = 0 WHERE building_id = $1`, [
    ID.buildingA,
  ]);
  await f.admin.query(`UPDATE building SET total_bays = 100 WHERE id = $1`, [ID.buildingA]);
  await f.admin.query(`UPDATE "user" SET phone_e164 = '+910000000001' WHERE id = $1`, [ID.adminA1]);
});
afterAll(async () => {
  await worker.disconnect();
  await f.close();
});

describe('creating a request', () => {
  it('queues an inbox entry, an email with a working link, and a delayed SMS for each company admin', async () => {
    const p = plate();
    const r = await requests.create(guard, {
      plate: p,
      companyId: ID.companyA1,
      purpose: 'Courier',
    });
    expect(r.status).toBe('created');
    const rows = await f.admin.query(
      `SELECT channel, status, user_id FROM notification WHERE access_request_id=$1 ORDER BY channel::text`,
      [r.id],
    );
    expect(rows.rows.map((x) => `${x.channel}:${x.status}`)).toEqual([
      'EMAIL:QUEUED',
      'INBOX:SENT',
      'SMS:QUEUED',
    ]);
    expect(rows.rows.every((x) => x.user_id === ID.adminA1)).toBe(true);
    const token = await tokenFor(r.id, ID.adminA1);
    const page = await requests.linkPage(token);
    expect(page).toMatchObject({
      plate: p,
      purpose: 'Courier',
      status: 'PENDING',
      tokenUsed: false,
    });
  });

  it('a repeat for the same plate and company returns the same request and sends nothing new', async () => {
    const p = plate();
    const a = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    const before = (
      await f.admin.query(
        `SELECT count(*)::int AS c FROM notification WHERE access_request_id=$1`,
        [a.id],
      )
    ).rows[0].c;
    const b = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    expect(b).toMatchObject({ status: 'duplicate', id: a.id });
    const after = (
      await f.admin.query(
        `SELECT count(*)::int AS c FROM notification WHERE access_request_id=$1`,
        [a.id],
      )
    ).rows[0].c;
    expect(after).toBe(before);
  });

  it('a company nobody can answer for goes to the building manager at once, not after the waiting time', async () => {
    await f.admin.query(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [ID.adminA2]);
    try {
      const alone = await requests.create(guard, { plate: plate(), companyId: ID.companyA2 });
      const asked = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
      await escalateAndExpire(worker, 'http://localhost:3000');
      expect((await requests.get(guard, alone.id)).status).toBe('ESCALATED');
      expect(await tokenFor(alone.id, ID.mgrA)).toBeTruthy();
      expect((await requests.get(guard, asked.id)).status).toBe('PENDING');
    } finally {
      await f.admin.query(`UPDATE "user" SET status = 'ACTIVE' WHERE id = $1`, [ID.adminA2]);
    }
  });

  it('refuses bad input, a blocklisted plate and people who are not guards', async () => {
    await rejects(
      requests.create(guard, { plate: '!', companyId: ID.companyA1 }),
      'plate_invalid_characters',
    );
    await rejects(requests.create(guard, { plate: plate(), companyId: 'nope' }), 'invalid_company');
    await rejects(
      requests.create(guard, { plate: plate(), companyId: ID.companyA1, purpose: 'x'.repeat(201) }),
      'purpose_too_long',
    );
    const b = plate();
    await f.admin.query(`INSERT INTO blocklist_entry (building_id, plate_norm) VALUES ($1,$2)`, [
      ID.buildingA,
      b,
    ]);
    await rejects(requests.create(guard, { plate: b, companyId: ID.companyA1 }), 'blocklisted');
    await rejects(requests.create(ca1, { plate: plate(), companyId: ID.companyA1 }), 'forbidden');
  });
});

describe('who sees what', () => {
  it("a company admin sees only their company's requests; a guard and the manager see the building's", async () => {
    const p = plate();
    const r = await requests.create(guard, { plate: p, companyId: ID.companyA2 });
    expect((await requests.list(ca2)).map((x) => x.id)).toContain(r.id);
    expect((await requests.list(ca1)).map((x) => x.id)).not.toContain(r.id);
    expect((await requests.list(mgr)).map((x) => x.id)).toContain(r.id);
    expect((await requests.get(guard, r.id)).plate).toBe(p);
    await rejects(requests.get(ca1, r.id), 'not_found');
    await rejects(requests.list(guard), 'forbidden');
  });
});

describe('answering', () => {
  it('approval from the console: the guard sees it, the car enters once on that approval, the request is used', async () => {
    const p = plate();
    const r = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    expect(await requests.decide(ca1, r.id, true)).toBe('approved');
    const v = await requests.get(guard, r.id);
    expect(v.status).toBe('APPROVED');
    expect(v.admitUntil!.getTime()).toBeGreaterThan(Date.now() + 2.9 * 3600_000);

    const look = await gate.lookup(guard, { plate: p, gateId: ID.gateA, requestId: r.id });
    expect(look).toMatchObject({
      outcome: 'ALLOW',
      reason: 'APPROVED_REQUEST',
      basis: { kind: 'REQUEST' },
    });
    const entry = await gate.record(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'IN',
      plate: p,
      requestId: r.id,
    });
    expect(entry.status).toMatch(/^accepted/);
    expect((await requests.get(guard, r.id)).used).toBe(true);
    // The same approval cannot admit a second time.
    await gate.record(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'OUT',
      plate: p,
    });
    const again = await gate.record(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'IN',
      plate: p,
      requestId: r.id,
    });
    expect(again.status).not.toMatch(/^accepted/);
  });

  it('a decline admits nobody; the second answer is told it was already answered', async () => {
    const p = plate();
    const r = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    expect(await requests.decide(mgr, r.id, false)).toBe('declined');
    await rejects(requests.decide(ca1, r.id, true), 'request_closed');
    const look = await gate.lookup(guard, { plate: p, gateId: ID.gateA, requestId: r.id });
    expect(look.outcome).toBe('ASK');
  });

  it("another company's admin and a guard cannot answer", async () => {
    const r = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    await rejects(requests.decide(ca2, r.id, true), 'forbidden');
    await rejects(requests.decide(guard, r.id, true), 'forbidden');
    expect((await requests.get(guard, r.id)).status).toBe('PENDING');
  });

  it('a link answers once: opening it changes nothing, the answer uses it up, a second try is told so', async () => {
    const p = plate();
    const r = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    const token = await tokenFor(r.id, ID.adminA1);
    await requests.linkPage(token);
    await requests.linkPage(token);
    expect((await requests.get(guard, r.id)).status).toBe('PENDING');
    expect(await requests.decideWithToken(token, true)).toBe('approved');
    await rejects(requests.decideWithToken(token, false), 'request_closed');
    expect(await requests.linkPage(token)).toMatchObject({ status: 'APPROVED', tokenUsed: true });
    await rejects(requests.decideWithToken('x'.repeat(43), true), 'not_found');
    await rejects(requests.decideWithToken('short', true), 'not_found');
  });

  it('console and link answers racing: exactly one wins', async () => {
    const r = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    const token = await tokenFor(r.id, ID.adminA1);
    const results = await Promise.allSettled([
      requests.decide(ca1, r.id, true),
      requests.decideWithToken(token, false),
      requests.decide(mgr, r.id, false),
      requests.decideWithToken(token, true),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const closed = results.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
    expect(closed.every((x) => (x.reason as AppError).code === 'request_closed')).toBe(true);
  });
});

describe('cancel and revoke', () => {
  it('the guard cancels an open request; a manager revokes an approval that is not used yet', async () => {
    const a = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    expect(await requests.cancel(guard, a.id)).toBe(true);
    expect((await requests.get(guard, a.id)).status).toBe('CANCELLED');
    await rejects(requests.decide(ca1, a.id, true), 'request_closed');

    const p = plate();
    const b = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    await requests.decide(ca1, b.id, true);
    await rejects(requests.revoke(guard, b.id), 'forbidden');
    await rejects(requests.revoke(ca1, b.id), 'forbidden');
    expect(await requests.revoke(mgr, b.id)).toBe(true);
    const look = await gate.lookup(guard, { plate: p, gateId: ID.gateA, requestId: b.id });
    expect(look.outcome).toBe('ASK');
  });
});

describe('inbox', () => {
  it('lists the recipient’s own messages, counts unread, and marks read', async () => {
    const before = await requests.unreadCount(ca1);
    const r = await requests.create(guard, {
      plate: plate(),
      companyId: ID.companyA1,
      purpose: 'Inbox test',
    });
    expect(await requests.unreadCount(ca1)).toBe(before + 1);
    const mine = await requests.inbox(ca1);
    const m = mine.find((x) => x.requestId === r.id)!;
    expect(m.subject).toContain('Gate approval needed');
    expect(m.read).toBe(false);
    expect((await requests.inbox(ca2)).some((x) => x.requestId === r.id)).toBe(false);
    await requests.markRead(ca1, m.id);
    expect(await requests.unreadCount(ca1)).toBe(before);
    // Marking someone else's message does nothing.
    await requests.markRead(ca2, m.id);
    expect((await requests.inbox(ca1)).find((x) => x.id === m.id)!.read).toBe(true);
  });
});

describe('what happened to the messages (FR-30, AC-REQ-16)', () => {
  it('the manager sees who, how, what and when, and never the text or the link', async () => {
    const r = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    await f.admin.query(
      `UPDATE notification SET status = 'FAILED', closed_at = '2026-12-01T10:00:00Z'
        WHERE access_request_id = $1 AND channel = 'EMAIL'`,
      [r.id],
    );
    await f.admin.query(
      `UPDATE notification SET status = 'CANCELLED', closed_at = '2026-12-01T10:05:00Z'
        WHERE access_request_id = $1 AND channel = 'SMS'`,
      [r.id],
    );
    const m = await requests.messages(mgr, r.id);
    const by = Object.fromEntries(m.rows.map((x) => [x.channel, x]));
    expect(by.EMAIL).toMatchObject({ status: 'FAILED', to: 'admin.a1' });
    expect(by.EMAIL!.at.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(by.SMS!.status).toBe('CANCELLED');
    expect(by.SMS!.at.toISOString()).toBe('2026-12-01T10:05:00.000Z');
    expect(by.INBOX!.status).toBe('SENT');
    expect(Object.keys(by.EMAIL!).sort()).toEqual(['at', 'channel', 'id', 'status', 'to']);
    const token = await tokenFor(r.id, ID.adminA1);
    expect(JSON.stringify(m)).not.toContain(token);
    expect((await requests.failedMessages(mgr)).get(r.id)).toBe(1);
  });

  it('nobody else can, and another building’s manager finds nothing', async () => {
    const r = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    for (const who of [guard, ca1, ca2]) {
      await rejects(requests.messages(who, r.id), 'forbidden');
      await rejects(requests.failedMessages(who), 'forbidden');
    }
    const mgrB = (await signIn(f, 'mgr.b@example.com')).ctx;
    await rejects(requests.messages(mgrB, r.id), 'not_found');
    await rejects(requests.messages(mgr, 'not-an-id'), 'not_found');
  });
});

describe('visitor passes', () => {
  const win = () => ({ validTo: new Date(Date.now() + 4 * 3600_000) });

  it('creates a pass whose page shows the code, and queues an email when the admin gave an address', async () => {
    const r = await passes.create(ca1, {
      visitorName: 'Meera Test',
      email: 'meera@example.com',
      ...win(),
    });
    if (r.existing) throw new Error('unexpected');
    expect(r.code).toMatch(/^\d{6}$/);
    const token = r.link.split('/p/')[1]!;
    const page = await passes.page(token);
    expect(page).toMatchObject({ visitorName: 'Meera Test', status: 'ACTIVE', code: r.code });
    expect(r.code).toBe(codeFor(f.config.APP_SECRET, token));
    const mail = await f.admin.query(
      `SELECT body_rendered FROM notification WHERE visitor_pass_id=$1 AND channel='EMAIL'`,
      [r.id],
    );
    expect(mail.rows[0].body_rendered).toContain(r.link);
    expect(await passes.page('x'.repeat(43))).toBeNull();
  });

  it('says so when somebody makes passes faster than a person would, also in parallel', async () => {
    await f.admin.query(
      `INSERT INTO visitor_pass (building_id, company_id, created_by, visitor_name, code_hmac, token_hash, valid_from, valid_to)
       SELECT $1, $2, $3, 'Many Passes', gen_random_uuid()::text, gen_random_uuid()::text, now(), now() + interval '1 hour'
         FROM generate_series(1, 57 - (SELECT count(*)::int FROM visitor_pass WHERE created_by = $3))`,
      [ID.buildingA, ID.companyA1, ID.adminA1],
    );
    try {
      const out = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          passes.create(ca1, { visitorName: `Burst ${i}`, ...win() }).then(
            () => 'created',
            (e: AppError) => e.code,
          ),
        ),
      );
      expect(out.filter((x) => x === 'created')).toHaveLength(3);
      expect(out.filter((x) => x === 'too_many_passes')).toHaveLength(5);
      expect(errorText('too_many_passes')).not.toBe(errorText('something_unknown'));
    } finally {
      await f.admin.query(
        `DELETE FROM visitor_pass WHERE visitor_name = 'Many Passes' OR visitor_name LIKE 'Burst %'`,
      );
    }
  });

  it('offers the existing pass for the same visitor and day; forceNew makes another', async () => {
    const first = await passes.create(ca1, { visitorName: 'Ravi Repeat', ...win() });
    const second = await passes.create(ca1, { visitorName: 'ravi repeat', ...win() });
    expect(second.existing).toBe(true);
    if (second.existing && !first.existing) expect(second.pass.id).toBe(first.id);
    const third = await passes.create(ca1, {
      visitorName: 'Ravi Repeat',
      forceNew: true,
      ...win(),
    });
    expect(third.existing).toBe(false);
  });

  it('a company admin sees and revokes only their own passes', async () => {
    const mine = await passes.create(ca1, { visitorName: 'Own Pass', ...win() });
    if (mine.existing) throw new Error('unexpected');
    expect((await passes.list(ca1)).rows.some((x) => x.id === mine.id)).toBe(true);
    expect((await passes.list(ca2)).rows.some((x) => x.id === mine.id)).toBe(false);
    await rejects(passes.revoke(ca2, mine.id), 'not_found');
    expect(await passes.revoke(ca1, mine.id)).toBe(true);
    expect((await passes.list(ca1)).rows.find((x) => x.id === mine.id)!.status).toBe('REVOKED');
    await rejects(passes.create(guard, { visitorName: 'X', ...win() }), 'forbidden');
  });

  it('a guard enters a visitor with the six-digit code; the plate is bound at first use and the pass cannot be reused', async () => {
    const r = await passes.create(ca2, { visitorName: 'Gate Visitor', maxEntries: 1, ...win() });
    if (r.existing) throw new Error('unexpected');
    const id = await passes.resolve(guard, { code: r.code });
    expect(id).toBe(r.id);
    // codes are random, so another live pass in the shared test database could own any given
    // six digits: a wrong code must simply never open this pass
    const wrong = r.code === '000000' ? '000001' : '000000';
    expect(await passes.resolve(guard, { code: wrong })).not.toBe(r.id);
    expect(await passes.resolve(guard, { code: 'abc' })).toBeNull();
    expect(await passes.resolve(guard, { token: r.link.split('/p/')[1]! })).toBe(r.id);
    await rejects(passes.resolve(ca1, { code: r.code }), 'forbidden');

    const p = plate();
    const look = await gate.lookup(guard, { plate: p, gateId: ID.gateA, passId: id! });
    expect(look).toMatchObject({ outcome: 'ALLOW', reason: 'PASS_VALID', basis: { kind: 'PASS' } });
    const entry = await gate.record(guard, {
      clientEventId: randomUUID(),
      gateId: ID.gateA,
      direction: 'IN',
      plate: p,
      passId: id!,
    });
    expect(entry.status).toMatch(/^accepted/);
    expect(await passes.resolve(guard, { code: r.code })).toBeNull();
    expect(await passes.resolve(guard, { token: r.link.split('/p/')[1]! })).toBeNull();
    const v = (await passes.list(ca2)).rows.find((x) => x.id === r.id)!;
    expect(v).toMatchObject({ plate: p, entriesUsed: 1, status: 'USED' });
  });

  it('a pass is only found in its own building', async () => {
    const r = await passes.create(ca1, { visitorName: 'Cross Building', ...win() });
    if (r.existing) throw new Error('unexpected');
    const mgrB = (await signIn(f, 'mgr.b@example.com')).ctx;
    expect(await passes.resolve(mgrB, { code: r.code })).toBeNull();
    expect(await passes.resolve(mgrB, { token: r.link.split('/p/')[1]! })).toBeNull();
  });

  it('rejects an empty name and a window in the past', async () => {
    await rejects(passes.create(ca1, { visitorName: ' ', ...win() }), 'invalid_pass');
    await rejects(
      passes.create(ca1, { visitorName: 'Late', validTo: new Date(Date.now() - 1000) }),
      'invalid_pass',
    );
  });
});

describe('limits and races (known issues 26, 33, 34, 48 to 53)', () => {
  it('two guards asking for the same plate and company at once get one request and one duplicate, never an error', async () => {
    const p = plate();
    const [a, b] = await Promise.all([
      requests.create(guard, { plate: p, companyId: ID.companyA1 }),
      requests.create(mgr, { plate: p, companyId: ID.companyA1 }),
    ]);
    expect(a.id).toBe(b.id);
    expect([a.status, b.status].sort()).toEqual(['created', 'duplicate']);
  });

  it('only that race is called a duplicate; any other failure stays a failure', async () => {
    const p = plate();
    const first = await requests.create(guard, { plate: p, companyId: ID.companyA1 });
    const failingOnce = (error: unknown) => {
      let calls = 0;
      const db = {
        ...f.db,
        withContext: (...a: Parameters<typeof f.db.withContext>) =>
          calls++ === 0 ? Promise.reject(error) : f.db.withContext(...a),
      } as typeof f.db;
      return new RequestService(db, 'http://localhost:3000').create(guard, {
        plate: p,
        companyId: ID.companyA1,
      });
    };
    const unique = (index: string) => ({
      code: 'P2010',
      meta: { driverAdapterError: { cause: { originalCode: '23505', constraint: { index } } } },
    });
    expect(await failingOnce(unique('access_request_open_key'))).toMatchObject({
      status: 'duplicate',
      id: first.id,
    });
    const other = unique('approval_token_token_hash_key');
    await expect(failingOnce(other)).rejects.toBe(other);
    const lost = new Error('connection lost after 23505 ms');
    await expect(failingOnce(lost)).rejects.toBe(lost);
  });

  it('wrong pass codes are limited to ten in five minutes per person', async () => {
    const fresh = new PassService(f.freshDb(), f.config.APP_SECRET, 'http://localhost:3000');
    for (let i = 0; i < 10; i++) expect(await fresh.resolve(guard, { code: '999999' })).toBeNull();
    await rejects(fresh.resolve(guard, { code: '999999' }), 'too_many_checks');
  });

  it('new requests are limited to 60 a minute per person', async () => {
    const fresh = new RequestService(f.freshDb(), 'http://localhost:3000');
    const p = plate();
    for (let i = 0; i < 60; i++) await fresh.create(guard, { plate: p, companyId: ID.companyA1 });
    await rejects(fresh.create(guard, { plate: p, companyId: ID.companyA1 }), 'too_many_requests');
  });

  it('thirty missed link lookups from one address block that address, and only that address', async () => {
    const fresh = new RequestService(f.freshDb(), 'http://localhost:3000');
    const bad = 'x'.repeat(43);
    for (let i = 0; i < 30; i++) expect(await fresh.linkPage(bad, '203.0.113.7')).toBeNull();
    const r = await fresh.create(guard, { plate: plate(), companyId: ID.companyA1 });
    const token = await tokenFor(r.id, ID.adminA1);
    expect(await fresh.linkPage(token, '203.0.113.7')).toBeNull();
    expect(await fresh.linkPage(token, '203.0.113.8')).not.toBeNull();
    await rejects(fresh.decideWithToken(token, true, '203.0.113.7'), 'too_many_attempts');
  });

  it('a lookup with a malformed request or pass id is refused, not passed to the database', async () => {
    await rejects(
      gate.lookup(guard, { plate: plate(), gateId: ID.gateA, requestId: 'nope' }),
      'invalid_request',
    );
    await rejects(
      gate.lookup(guard, { plate: plate(), gateId: ID.gateA, passId: 'nope' }),
      'invalid_pass',
    );
  });
});

describe('a suspended company', () => {
  const setStatus = (status: string) =>
    f.admin.query(`UPDATE company SET status = $1::company_status WHERE id = $2`, [
      status,
      ID.companyA1,
    ]);
  const statusOf = async (id: string) =>
    (await f.admin.query(`SELECT status FROM access_request WHERE id = $1`, [id])).rows[0].status;

  it('cannot answer by link or in the console; the building manager still can', async () => {
    const byLink = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    const byConsole = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    const token = await tokenFor(byLink.id, ID.adminA1);
    await setStatus('SUSPENDED');
    try {
      const answer = (c: typeof mgr, id: string) =>
        f.db.withContext(
          {
            userId: c.userId,
            buildingId: ID.buildingA,
            companyId: c.companyId ?? '',
            role: c.role!,
          },
          (tx) =>
            tx.$queryRaw<{ out_status: string }[]>`
              SELECT out_status FROM request_decide(${id}::uuid, true, NULL)`,
        );
      expect((await f.db.anonymous.decideWithToken(hashToken(token), true)).status).toBe(
        'forbidden',
      );
      expect((await answer(ca1, byConsole.id))[0]!.out_status).toBe('forbidden');
      expect(await statusOf(byLink.id)).toBe('PENDING');
      expect(await statusOf(byConsole.id)).toBe('PENDING');
      expect((await answer(mgr, byConsole.id))[0]!.out_status).toBe('approved');
    } finally {
      await setStatus('ACTIVE');
    }
  });

  it('an approval given at the moment of the suspension does not survive it', async () => {
    const r = await requests.create(guard, { plate: plate(), companyId: ID.companyA1 });
    const c = await f.admin.connect();
    let suspended: Promise<unknown> | undefined;
    try {
      await c.query('BEGIN');
      await c.query(
        `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
                set_config('app.company_id',$3,true), set_config('app.role','company_admin',true)`,
        [ID.adminA1, ID.buildingA, ID.companyA1],
      );
      const d = await c.query(`SELECT out_status FROM request_decide($1, true, NULL)`, [r.id]);
      expect(d.rows[0].out_status).toBe('approved');
      // The suspension starts while the answer is not committed yet, and has to wait for it.
      suspended = setStatus('SUSPENDED');
      await new Promise((done) => setTimeout(done, 200));
      await c.query('COMMIT');
      await suspended;
      expect(await statusOf(r.id)).toBe('REVOKED');
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await suspended;
      await setStatus('ACTIVE');
    }
  });

  it('loses the approvals its own admin gave and nobody used; a manager approval and a used one stand', async () => {
    const make = async (by: string, consumed: boolean) =>
      (
        await f.admin.query(
          `INSERT INTO access_request (building_id, company_id, plate_norm, status, deadline_at, hard_deadline_at,
                                       decided_by, decided_channel, decided_at, admit_until, consumed_at)
           VALUES ($1,$2,$3,'APPROVED', now() + interval '5 minutes', now() + interval '30 minutes', $4, 'INBOX',
                   now(), now() + interval '30 minutes', CASE WHEN $5 THEN now() END) RETURNING id`,
          [ID.buildingA, ID.companyA1, plate(), by, consumed],
        )
      ).rows[0].id as string;
    const own = await make(ID.adminA1, false);
    const used = await make(ID.adminA1, true);
    const managers = await make(ID.mgrA, false);
    await setStatus('SUSPENDED');
    try {
      expect(await statusOf(own)).toBe('REVOKED');
      expect(await statusOf(used)).toBe('APPROVED');
      expect(await statusOf(managers)).toBe('APPROVED');
      const audit = await f.admin.query(
        `SELECT detail FROM audit_log WHERE action = 'request.revoked' AND subject_id = $1`,
        [own],
      );
      expect(audit.rows).toEqual([{ detail: { reason: 'company_suspended' } }]);
    } finally {
      await setStatus('ACTIVE');
    }
  });
});
