import { newToken, hashToken, requestMessage, smsText, type Rendered } from '@gatebay/shared';
import type { Db, Tx } from './index';

/**
 * Notifications (FR-29, FR-30). One row per message per channel; a sender never touches the network here. Adapters
 * are fakes in dev and demo (HANDOFF rule 6): nothing is sent, the row says so.
 */
export interface Recipient {
  userId: string;
  email: string;
  phone: string | null;
  /** The raw approval token for this person's link. Only its hash is in the database. */
  token: string;
}

const body = (r: Rendered) => `${r.subject}\n\n${r.text}`;

/**
 * Queues the messages for one request: an inbox entry and an email now, and an SMS after `smsDelayMinutes` (at once
 * for an escalation). An email that fails for good moves the SMS up (see dispatchDue).
 */
export async function queueRequestMessages(
  tx: Tx,
  a: {
    buildingId: string;
    requestId: string;
    plate: string;
    company: string;
    building: string;
    purpose: string | null;
    appUrl: string;
    kind: 'new' | 'escalated';
    smsDelayMinutes: number;
    recipients: Recipient[];
  },
): Promise<void> {
  const delay = a.kind === 'new' ? a.smsDelayMinutes : 0;
  const template = `request.${a.kind}`;
  for (const r of a.recipients) {
    const link = `${a.appUrl.replace(/\/$/, '')}/r/${r.token}`;
    const msg = requestMessage(a.kind, {
      plate: a.plate,
      company: a.company,
      purpose: a.purpose,
      building: a.building,
      link,
    });
    const inbox: Rendered = {
      subject: msg.subject,
      text: `${a.plate} for ${a.company}.${a.purpose ? ` ${a.purpose}.` : ''} Open Requests to answer.`,
    };
    await tx.$executeRaw`
      INSERT INTO notification (building_id, access_request_id, user_id, channel, template, body_rendered, status, sent_at)
      VALUES (${a.buildingId}::uuid, ${a.requestId}::uuid, ${r.userId}::uuid, 'INBOX', ${template}, ${body(inbox)}, 'SENT', now())`;
    await tx.$executeRaw`
      INSERT INTO notification (building_id, access_request_id, user_id, channel, recipient_address, template, body_rendered)
      VALUES (${a.buildingId}::uuid, ${a.requestId}::uuid, ${r.userId}::uuid, 'EMAIL', ${r.email}, ${template}, ${body(msg)})`;
    if (r.phone) {
      const sms = smsText(msg, link);
      await tx.$executeRaw`
        INSERT INTO notification (building_id, access_request_id, user_id, channel, recipient_address, template, body_rendered, send_after)
        VALUES (${a.buildingId}::uuid, ${a.requestId}::uuid, ${r.userId}::uuid, 'SMS', ${r.phone}, ${template}, ${sms},
                now() + make_interval(mins => ${delay}::int))`;
    }
  }
}

export interface Transport {
  send(m: { channel: 'EMAIL' | 'SMS'; to: string; body: string }): Promise<{
    ok: boolean;
    status?: 'SENT' | 'SUPPRESSED_DEMO';
    providerId?: string;
  }>;
}

let fakeCounter = 0;
/** Sends nothing. An address containing "bounce" fails for good, which lets the fallback to SMS be demonstrated. */
export const fakeTransport: Transport = {
  async send(m) {
    if (m.to.includes('bounce')) return { ok: false };
    return { ok: true, status: 'SUPPRESSED_DEMO', providerId: `fake-${++fakeCounter}` };
  },
};

interface Due {
  id: string;
  channel: 'EMAIL' | 'SMS';
  recipient_address: string | null;
  body_rendered: string | null;
  access_request_id: string | null;
  user_id: string | null;
  template: string;
  request_status: string | null;
}

/** One run sends at most this many, claimed a few at a time so that one claim never has to cover a long queue. */
const RUN_LIMIT = 100;
const CLAIM_SIZE = 10;
/** A provider that does not answer is treated like one that refused. */
const SEND_TIMEOUT_MS = 20_000;
/** Longer than CLAIM_SIZE sends that all time out, so a claim cannot run out under a worker that is still busy. */
const CLAIM_MS = 5 * 60_000;

/** Takes the next few messages for this worker. SKIP LOCKED and `claimed_until` keep every other worker off them. */
async function claimDue(
  tx: Tx,
  now: Date,
  limit: number,
): Promise<{ send: Due[]; cancelled: number }> {
  const due = await tx.$queryRaw<Due[]>`
    SELECT n.id, n.channel, n.recipient_address, n.body_rendered, n.access_request_id, n.user_id, n.template,
           r.status::text AS request_status
      FROM notification n LEFT JOIN access_request r ON r.id = n.access_request_id AND r.building_id = n.building_id
     WHERE n.status = 'QUEUED' AND n.channel IN ('EMAIL', 'SMS') AND n.send_after <= ${now}::timestamptz
       AND (n.claimed_until IS NULL OR n.claimed_until <= ${now}::timestamptz)
     ORDER BY n.send_after LIMIT ${limit} FOR UPDATE OF n SKIP LOCKED`;
  const stale = (n: Due) =>
    (n.template.startsWith('request.') &&
      !['PENDING', 'ESCALATED'].includes(n.request_status ?? '')) ||
    !n.recipient_address ||
    !n.body_rendered;
  const send = due.filter((n) => !stale(n));
  const cancel = due.filter(stale).map((n) => n.id);
  if (cancel.length > 0)
    await tx.$executeRaw`UPDATE notification SET status = 'CANCELLED' WHERE id = ANY(${cancel}::uuid[])`;
  if (send.length > 0)
    await tx.$executeRaw`
      UPDATE notification SET claimed_until = ${new Date(now.getTime() + CLAIM_MS)}::timestamptz
       WHERE id = ANY(${send.map((n) => n.id)}::uuid[])`;
  return { send, cancelled: cancel.length };
}

type SendResult = Awaited<ReturnType<Transport['send']>>;

/** A transport that throws or hangs counts as a failed send, so the fallback runs and the rest of the batch goes on. */
async function trySend(transport: Transport, n: Due): Promise<SendResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      transport.send({ channel: n.channel, to: n.recipient_address!, body: n.body_rendered! }),
      new Promise<SendResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false }), SEND_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends what is due. A message about a request that is no longer open is cancelled instead of sent. A hard failure of
 * the email brings the same person's SMS forward (FR-30).
 *
 * No transaction is open while a provider is being called: messages are claimed in one short transaction, sent, and
 * each result is recorded on its own. A worker that dies in between leaves its claim to run out, and the message is
 * then sent by the next run: possibly twice, never not at all.
 */
export async function dispatchDue(
  db: Db,
  transport: Transport = fakeTransport,
  now: Date = new Date(),
): Promise<{ sent: number; failed: number; cancelled: number }> {
  const out = { sent: 0, failed: 0, cancelled: 0 };
  const started = Date.now();
  // The caller's time plus what this run has taken, so that late claims are as long as early ones.
  const clock = () => new Date(now.getTime() + (Date.now() - started));
  for (let left = RUN_LIMIT; left > 0;) {
    const batch = await db.withContext({ role: 'worker' }, (tx) =>
      claimDue(tx, clock(), Math.min(left, CLAIM_SIZE)),
    );
    const claimed = batch.send.length + batch.cancelled;
    if (claimed === 0) break;
    left -= claimed;
    out.cancelled += batch.cancelled;
    for (const n of batch.send) {
      const r = await trySend(transport, n);
      await db.withContext({ role: 'worker' }, (tx) => recordResult(tx, n, r, clock()));
      if (r.ok) out.sent++;
      else out.failed++;
    }
  }
  return out;
}

async function recordResult(tx: Tx, n: Due, r: SendResult, at: Date): Promise<void> {
  if (r.ok) {
    await tx.$executeRaw`
      UPDATE notification SET status = ${r.status ?? 'SENT'}::notification_status, provider_id = ${r.providerId ?? null},
             sent_at = ${at}::timestamptz, claimed_until = NULL WHERE id = ${n.id}::uuid`;
    return;
  }
  await tx.$executeRaw`UPDATE notification SET status = 'FAILED', claimed_until = NULL WHERE id = ${n.id}::uuid`;
  if (n.channel === 'EMAIL' && n.access_request_id && n.user_id)
    await tx.$executeRaw`
      UPDATE notification SET send_after = ${at}::timestamptz
       WHERE access_request_id = ${n.access_request_id}::uuid AND user_id = ${n.user_id}::uuid
         AND channel = 'SMS' AND status = 'QUEUED' AND send_after > ${at}::timestamptz`;
}

/**
 * Timeouts (FR-16). At `deadline_at` a pending request becomes ESCALATED and the building managers are told, each
 * with their own link. At `hard_deadline_at` an unanswered request becomes EXPIRED. Each is one conditional UPDATE,
 * so an answer that arrives at the same moment simply wins.
 */
export async function escalateAndExpire(
  db: Db,
  appUrl: string,
  at?: Date,
): Promise<{ escalated: number; expired: number }> {
  return db.withContext({ role: 'worker' }, async (tx) => {
    // Deadlines were written with the database's clock, so they are compared with it too (known issue 34). A caller
    // may pass a time, which is how the tests move the clock.
    const now = at ?? (await tx.$queryRaw<{ n: Date }[]>`SELECT now() AS n`)[0]!.n;
    const expired = await tx.$queryRaw<{ id: string; building_id: string }[]>`
      UPDATE access_request SET status = 'EXPIRED'
       WHERE status IN ('PENDING', 'ESCALATED') AND hard_deadline_at <= ${now}::timestamptz
      RETURNING id, building_id`;
    for (const e of expired)
      await tx.$executeRaw`
        INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id)
        VALUES (${e.building_id}::uuid, 'SYSTEM', 'request.expired', 'access_request', ${e.id}::uuid)`;
    // A pass past its end moves to EXPIRED, so its six-digit code is free again and the pass list tells the truth
    // (known issue 34). The gate already refused it by date; this only closes the loop.
    await tx.$executeRaw`
      UPDATE visitor_pass SET status = 'EXPIRED'
       WHERE status = 'ACTIVE' AND valid_to <= ${now}::timestamptz`;

    const esc = await tx.$queryRaw<
      {
        id: string;
        building_id: string;
        plate_norm: string;
        purpose: string | null;
        company_name: string;
        building_name: string;
        sms_after: number;
        hard_deadline_at: Date;
      }[]
    >`
      WITH up AS (
        UPDATE access_request SET status = 'ESCALATED'
         WHERE status = 'PENDING' AND deadline_at <= ${now}::timestamptz AND hard_deadline_at > ${now}::timestamptz
        RETURNING id, building_id, company_id, plate_norm, purpose, hard_deadline_at)
      SELECT up.id, up.building_id, up.plate_norm, up.purpose, c.name AS company_name, b.name AS building_name,
             b.sms_after_minutes AS sms_after, up.hard_deadline_at
        FROM up JOIN company c ON c.id = up.company_id AND c.building_id = up.building_id
        JOIN building b ON b.id = up.building_id`;
    for (const r of esc) {
      const managers = await tx.$queryRaw<
        { id: string; email: string; phone_e164: string | null }[]
      >`
        SELECT u.id, u.email, u.phone_e164 FROM membership m JOIN "user" u ON u.id = m.user_id
         WHERE m.building_id = ${r.building_id}::uuid AND m.role = 'building_manager' AND u.status = 'ACTIVE'`;
      const recipients = [];
      for (const m of managers) {
        const token = newToken();
        await tx.$executeRaw`
          INSERT INTO approval_token (building_id, access_request_id, recipient_user_id, token_hash, channel, expires_at)
          VALUES (${r.building_id}::uuid, ${r.id}::uuid, ${m.id}::uuid, ${hashToken(token)}, 'EMAIL',
                  ${r.hard_deadline_at}::timestamptz + interval '1 hour')`;
        recipients.push({ userId: m.id, email: m.email, phone: m.phone_e164, token });
      }
      await queueRequestMessages(tx, {
        buildingId: r.building_id,
        requestId: r.id,
        plate: r.plate_norm,
        company: r.company_name,
        building: r.building_name,
        purpose: r.purpose,
        appUrl,
        kind: 'escalated',
        smsDelayMinutes: r.sms_after,
        recipients,
      });
      await tx.$executeRaw`
        INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id)
        VALUES (${r.building_id}::uuid, 'SYSTEM', 'request.escalated', 'access_request', ${r.id}::uuid)`;
    }
    return { escalated: esc.length, expired: expired.length };
  });
}
