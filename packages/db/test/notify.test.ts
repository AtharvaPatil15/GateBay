import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashToken, newToken } from '@gatebay/shared';
import {
  clearClosedMessages,
  createDb,
  dispatchDue,
  escalateAndExpire,
  queueRequestMessages,
} from '../src/index';
import { env } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

/** Timeouts, escalation and message delivery, run as the worker role against the fixture world. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 3 });
const db = createDb(env('DATABASE_URL_WORKER'), { poolMax: 3 });
const MIN = 60_000;

async function newRequest(plate: string, o: { deadlineMin?: number; hardMin?: number } = {}) {
  const { rows } = await admin.query(
    `INSERT INTO access_request (building_id, company_id, plate_norm, purpose, deadline_at, hard_deadline_at)
     VALUES ($1,$2,$3,'delivery', now() + make_interval(mins => $4), now() + make_interval(mins => $5)) RETURNING id`,
    [ID.buildingA, ID.companyA1, plate, o.deadlineMin ?? 5, o.hardMin ?? 30],
  );
  return rows[0].id as string;
}
const state = async (id: string) =>
  (await admin.query(`SELECT status FROM access_request WHERE id=$1`, [id])).rows[0]
    .status as string;
const notes = async (id: string) =>
  (
    await admin.query(
      `SELECT channel, status, template, user_id, body_rendered FROM notification WHERE access_request_id=$1 ORDER BY channel::text, created_at`,
      [id],
    )
  ).rows;

/** The addresses come from the person's own row, never from the caller. */
async function queue(requestId: string, o: { phone?: string | null; email?: string } = {}) {
  const token = newToken();
  await admin.query(`UPDATE "user" SET email = $2, phone_e164 = $3 WHERE id = $1`, [
    ID.adminA1,
    o.email ?? 'a1@example.com',
    o.phone === undefined ? '+910000000001' : o.phone,
  ]);
  await db.withContext({ role: 'worker' }, (tx) =>
    queueRequestMessages(tx, {
      requestId,
      plate: 'MH12NT0001',
      company: 'Fixture Co',
      building: 'Tower',
      purpose: 'delivery',
      appUrl: 'http://localhost:3000',
      kind: 'new',
      recipients: [{ userId: ID.adminA1, token }],
    }),
  );
  return token;
}

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await db.disconnect();
});

describe('message queue', () => {
  it('an inbox entry and an email at once, an SMS after the delay, and the link carries the raw token', async () => {
    const id = await newRequest('MH12NT0001');
    const token = await queue(id);
    const n = await notes(id);
    expect(n.map((x) => `${x.channel}:${x.status}`)).toEqual([
      'EMAIL:QUEUED',
      'INBOX:SENT',
      'SMS:QUEUED',
    ]);
    expect(n.find((x) => x.channel === 'EMAIL').body_rendered).toContain(`/r/${token}`);
    const sms = await admin.query(
      `SELECT send_after > now() + interval '90 seconds' AS later FROM notification WHERE access_request_id=$1 AND channel='SMS'`,
      [id],
    );
    expect(sms.rows[0].later).toBe(true);
    // Only the hash of the token is stored as a credential.
    const dump = await admin.query(
      `SELECT count(*)::int AS n FROM approval_token WHERE token_hash=$1`,
      [token],
    );
    expect(dump.rows[0].n).toBe(0);
  });

  it('no phone, no SMS', async () => {
    const id = await newRequest('MH12NT0002');
    await queue(id, { phone: null });
    expect((await notes(id)).map((x) => x.channel)).toEqual(['EMAIL', 'INBOX']);
  });
});

describe('delivery', () => {
  it('sends the email now (as a demo suppression), the SMS only when due, and nothing for an answered request', async () => {
    const id = await newRequest('MH12NT0010');
    await queue(id);
    const r1 = await dispatchDue(db, undefined, new Date());
    expect(r1.sent).toBeGreaterThanOrEqual(1);
    expect((await notes(id)).filter((x) => x.channel === 'EMAIL')[0].status).toBe(
      'SUPPRESSED_DEMO',
    );
    expect((await notes(id)).filter((x) => x.channel === 'SMS')[0].status).toBe('QUEUED');

    // Answered before the SMS delay: the SMS is cancelled, never sent.
    await admin.query(`UPDATE access_request SET status='APPROVED' WHERE id=$1`, [id]);
    await dispatchDue(db, undefined, new Date(Date.now() + 3 * MIN));
    expect((await notes(id)).filter((x) => x.channel === 'SMS')[0].status).toBe('CANCELLED');
  });

  it('an unanswered request gets its SMS after the delay', async () => {
    const id = await newRequest('MH12NT0011');
    await queue(id);
    await dispatchDue(db, undefined, new Date(Date.now() + 3 * MIN));
    expect((await notes(id)).filter((x) => x.channel === 'SMS')[0].status).toBe('SUPPRESSED_DEMO');
  });

  it('an email that fails for good brings the SMS forward', async () => {
    const id = await newRequest('MH12NT0012');
    await queue(id, { email: 'bounce@example.com' });
    const r = await dispatchDue(db, undefined, new Date());
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect((await notes(id)).filter((x) => x.channel === 'EMAIL')[0].status).toBe('FAILED');
    // The SMS was due a couple of minutes later; the failure made it due now, so the next pass sends it.
    await dispatchDue(db, undefined, new Date());
    expect((await notes(id)).filter((x) => x.channel === 'SMS')[0].status).toBe('SUPPRESSED_DEMO');
  });

  it('a message that was really sent keeps no text, and so no answer link (known issue 28)', async () => {
    const id = await newRequest('MH12NT0014');
    const token = await queue(id);
    const real = { send: async () => ({ ok: true, providerId: 'p-1' }) };
    await dispatchDue(db, real, new Date(Date.now() + 3 * MIN));
    const n = await notes(id);
    for (const channel of ['EMAIL', 'SMS'])
      expect(n.find((x) => x.channel === channel)).toMatchObject({
        status: 'SENT',
        body_rendered: null,
      });
    // The inbox entry is what the person reads in the console. It never held the link.
    const inbox = n.find((x) => x.channel === 'INBOX').body_rendered as string;
    expect(inbox).toContain('MH12NT0001');
    expect(inbox).not.toContain(token);
  });

  it('a demo message keeps its text for the outbox', async () => {
    const id = await newRequest('MH12NT0015');
    const token = await queue(id);
    await dispatchDue(db);
    const email = (await notes(id)).find((x) => x.channel === 'EMAIL');
    expect(email.status).toBe('SUPPRESSED_DEMO');
    expect(email.body_rendered).toContain(token);
  });

  it('a failed or cancelled message records when', async () => {
    const failed = await newRequest('MH12NT0016');
    await queue(failed, { email: 'bounce@example.com' });
    const answered = await newRequest('MH12NT0017');
    await queue(answered);
    await admin.query(`UPDATE access_request SET status='APPROVED' WHERE id=$1`, [answered]);
    await dispatchDue(db, undefined, new Date(Date.now() + 3 * MIN));
    const closed = async (id: string) =>
      (
        await admin.query(
          `SELECT channel, status FROM notification
            WHERE access_request_id=$1 AND closed_at IS NOT NULL ORDER BY channel::text`,
          [id],
        )
      ).rows;
    expect(await closed(failed)).toEqual([{ channel: 'EMAIL', status: 'FAILED' }]);
    expect(await closed(answered)).toEqual([
      { channel: 'EMAIL', status: 'CANCELLED' },
      { channel: 'SMS', status: 'CANCELLED' },
    ]);
  });

  it('two workers do not send the same message twice', async () => {
    const id = await newRequest('MH12NT0013');
    await queue(id);
    const sent = await Promise.all([dispatchDue(db), dispatchDue(db), dispatchDue(db)]);
    const emails = (await notes(id)).filter((x) => x.channel === 'EMAIL');
    expect(emails).toHaveLength(1);
    expect(emails[0].status).toBe('SUPPRESSED_DEMO');
    expect(sent.reduce((a, b) => a + b.sent, 0)).toBeGreaterThanOrEqual(1);
  });
});

describe('the text of a message that did not go out', () => {
  const real = { send: async () => ({ ok: false }) };
  /** A request with a failed email and a cancelled SMS, whose texts hold a working answer link. */
  async function unsent(plate: string) {
    const id = await newRequest(plate);
    const token = await queue(id);
    await dispatchDue(db, real, new Date()); // the email fails
    await admin.query(
      `UPDATE notification SET status = 'CANCELLED' WHERE access_request_id = $1 AND channel = 'SMS'`,
      [id],
    );
    return { id, token };
  }
  const texts = async (id: string) =>
    Object.fromEntries((await notes(id)).map((n) => [n.channel, n.body_rendered as string | null]));
  const close = (id: string, status: string) =>
    admin.query(`UPDATE access_request SET status = $2::request_status WHERE id = $1`, [
      id,
      status,
    ]);
  const inDemo = (yes: boolean) =>
    admin.query(`UPDATE organisation SET sandbox_id = $2 WHERE id = $1`, [
      ID.orgA,
      yes ? ID.sandboxA : null,
    ]);
  beforeAll(() => inDemo(false));
  afterAll(() => inDemo(true));

  it('goes once the request is closed, however it was closed', async () => {
    for (const status of ['APPROVED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'REVOKED']) {
      const { id, token } = await unsent('MH12NT0030');
      await clearClosedMessages(db);
      expect((await texts(id)).EMAIL).toContain(token); // still open: nothing is touched
      await close(id, status);
      expect(await clearClosedMessages(db)).toEqual({ cleared: 2 });
      const after = await texts(id);
      expect(after).toMatchObject({ EMAIL: null, SMS: null });
      expect(after.INBOX).toContain('MH12NT0001'); // what the person reads, and it never held the link
      expect(await clearClosedMessages(db)).toEqual({ cleared: 0 });
      expect((await notes(id)).map((n) => n.status)).toEqual(['FAILED', 'SENT', 'CANCELLED']);
    }
  });

  it('stays in a demo sandbox, whose outbox shows it, and goes with the sandbox', async () => {
    const { id, token } = await unsent('MH12NT0031');
    await close(id, 'APPROVED');
    await inDemo(true);
    try {
      expect(await clearClosedMessages(db)).toEqual({ cleared: 0 });
      expect((await texts(id)).SMS).toContain(token);
    } finally {
      await inDemo(false);
    }
    expect(await clearClosedMessages(db)).toEqual({ cleared: 2 });
  });
});

describe('a slow provider (no transaction is open while it is called)', () => {
  const COUNT = 40;
  const slow = (calls: string[], ms: number) => ({
    async send(m: { to: string }) {
      calls.push(m.to);
      await new Promise((done) => setTimeout(done, ms));
      return { ok: true as const, status: 'SENT' as const };
    },
  });
  const fill = async (tag: string) => {
    // whatever other tests left waiting would be counted here
    await admin.query(`UPDATE notification SET status = 'CANCELLED' WHERE status = 'QUEUED'`);
    await admin.query(
      `INSERT INTO notification (building_id, user_id, channel, recipient_address, template, body_rendered)
       SELECT $1, $2, 'EMAIL', $3 || g || '@example.com', 'test.slow', 'text' FROM generate_series(1, $4::int) g`,
      [ID.buildingA, ID.adminA1, tag, COUNT],
    );
  };
  const statuses = async (tag: string) =>
    (
      await admin.query(
        `SELECT status, count(*)::int AS n FROM notification WHERE recipient_address LIKE $1 || '%' GROUP BY status`,
        [tag],
      )
    ).rows;

  it('sends forty messages at 150 ms each, once each', async () => {
    await fill('slow');
    const calls: string[] = [];
    const r = await dispatchDue(db, slow(calls, 150));
    expect(r).toEqual({ sent: COUNT, failed: 0, cancelled: 0 });
    expect(await statuses('slow')).toEqual([{ status: 'SENT', n: COUNT }]);
    expect(calls).toHaveLength(COUNT);
  });

  it('two runs at the same time share the work and never send one message twice', async () => {
    await fill('pair');
    const calls: string[] = [];
    const runs = await Promise.all([
      dispatchDue(db, slow(calls, 20)),
      dispatchDue(db, slow(calls, 20)),
    ]);
    expect(runs.reduce((a, r) => a + r.sent, 0)).toBe(COUNT);
    expect(calls).toHaveLength(COUNT);
    expect(new Set(calls).size).toBe(COUNT);
    expect(await statuses('pair')).toEqual([{ status: 'SENT', n: COUNT }]);
  });

  it('a provider that never answers is given 20 seconds, then counts as failed, and the rest still goes out', async () => {
    await admin.query(`UPDATE notification SET status = 'CANCELLED' WHERE status = 'QUEUED'`);
    const stuck = await newRequest('MH12NT0030');
    await queue(stuck, { email: 'hangs@example.com' });
    const fine = await newRequest('MH12NT0031');
    await queue(fine);
    // The send limit is the only 20 second timer; here it runs out at once, and every other timer is left alone.
    const real = globalThis.setTimeout;
    const limit = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) =>
        (real as unknown as (...a: unknown[]) => unknown)(
          fn,
          ms === 20_000 ? 0 : ms,
          ...rest,
        )) as never);
    let answer: (r: { ok: boolean }) => void = () => undefined;
    try {
      const r = await dispatchDue(db, {
        send: (m) =>
          m.to.startsWith('hangs')
            ? new Promise((resolve) => (answer = resolve))
            : Promise.resolve({ ok: true }),
      });
      // The other person's email, and the SMS that takes over from the one that hung.
      expect(r).toEqual({ sent: 2, failed: 1, cancelled: 0 });
    } finally {
      limit.mockRestore();
    }
    const of = async (id: string, channel: string) =>
      (await notes(id)).find((x) => x.channel === channel)?.status;
    expect(await of(stuck, 'EMAIL')).toBe('FAILED');
    expect(await of(fine, 'EMAIL')).toBe('SENT');
    expect(await of(stuck, 'SMS')).toBe('SENT');
    // An answer that comes after all changes nothing.
    answer({ ok: true });
    await dispatchDue(db);
    expect(await of(stuck, 'EMAIL')).toBe('FAILED');
  });

  it('a message claimed by a worker that died waits for the claim to end, then is sent', async () => {
    await fill('dead');
    await admin.query(
      `UPDATE notification SET claimed_until = now() + interval '5 minutes' WHERE recipient_address LIKE 'dead%'`,
    );
    expect((await dispatchDue(db)).sent).toBe(0);
    expect((await dispatchDue(db, undefined, new Date(Date.now() + 6 * MIN))).sent).toBe(COUNT);
  });
});

describe('timeouts', () => {
  it('escalates at the deadline: the manager is told with their own working link', async () => {
    const id = await newRequest('MH12NT0020', { deadlineMin: -1, hardMin: 30 });
    const r = await escalateAndExpire(db, 'http://localhost:3000');
    expect(r.escalated).toBeGreaterThanOrEqual(1);
    expect(await state(id)).toBe('ESCALATED');
    const n = await notes(id);
    expect(
      n.some(
        (x) => x.template === 'request.escalated' && x.user_id === ID.mgrA && x.channel === 'INBOX',
      ),
    ).toBe(true);
    const email = n.find((x) => x.channel === 'EMAIL' && x.user_id === ID.mgrA);
    const token = /\/r\/([A-Za-z0-9_-]+)/.exec(email.body_rendered)![1]!;
    const row = await admin.query(
      `SELECT recipient_user_id FROM approval_token WHERE token_hash=$1`,
      [hashToken(token)],
    );
    expect(row.rows[0].recipient_user_id).toBe(ID.mgrA);
    // A second run does nothing more.
    expect((await escalateAndExpire(db, 'http://localhost:3000')).escalated).toBe(0);
    expect((await notes(id)).length).toBe(n.length);
  });

  it('expires at the hard deadline, from either open state', async () => {
    const a = await newRequest('MH12NT0021', { deadlineMin: -10, hardMin: -1 });
    const b = await newRequest('MH12NT0022', { deadlineMin: -10, hardMin: -1 });
    await admin.query(`UPDATE access_request SET status='ESCALATED' WHERE id=$1`, [b]);
    await escalateAndExpire(db, 'http://localhost:3000');
    expect(await state(a)).toBe('EXPIRED');
    expect(await state(b)).toBe('EXPIRED');
    const audit = await admin.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action='request.expired' AND subject_id = ANY($1::uuid[])`,
      [[a, b]],
    );
    expect(audit.rows[0].n).toBe(2);
  });

  it('leaves answered and not-yet-due requests alone', async () => {
    const answered = await newRequest('MH12NT0023', { deadlineMin: -10, hardMin: -1 });
    await admin.query(
      `UPDATE access_request SET status='APPROVED', admit_until = now() + interval '1 hour' WHERE id=$1`,
      [answered],
    );
    const fresh = await newRequest('MH12NT0024');
    await escalateAndExpire(db, 'http://localhost:3000');
    expect(await state(answered)).toBe('APPROVED');
    expect(await state(fresh)).toBe('PENDING');
  });
});

describe('passes past their end (known issue 34)', () => {
  it('moves an active pass past its end to EXPIRED and leaves a running one alone', async () => {
    const old = (
      await admin.query(
        `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, valid_from, valid_to)
         VALUES ($1,$2,'Old','code-old-1','tok-old-1', now() - interval '2 days', now() - interval '1 day') RETURNING id`,
        [ID.buildingA, ID.companyA1],
      )
    ).rows[0].id as string;
    const live = (
      await admin.query(
        `INSERT INTO visitor_pass (building_id, company_id, visitor_name, code_hmac, token_hash, valid_from, valid_to)
         VALUES ($1,$2,'Live','code-live-1','tok-live-1', now(), now() + interval '1 day') RETURNING id`,
        [ID.buildingA, ID.companyA1],
      )
    ).rows[0].id as string;
    await escalateAndExpire(db, 'http://localhost:3000');
    const st = async (id: string) =>
      (await admin.query(`SELECT status FROM visitor_pass WHERE id=$1`, [id])).rows[0].status;
    expect(await st(old)).toBe('EXPIRED');
    expect(await st(live)).toBe('ACTIVE');
  });
});
