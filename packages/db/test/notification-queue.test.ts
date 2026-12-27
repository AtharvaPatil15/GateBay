import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext } from './helpers';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/**
 * Known issue 32: messages are created only by queue_request_message and queue_pass_message. The text comes from the
 * caller; who gets it, at which address and in which building does not.
 */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const worker = new pg.Pool({ connectionString: env('DATABASE_URL_WORKER'), max: 2 });

const guardA: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const mgrA: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const mgrB: Ctx = { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' };
const admin1: Ctx = {
  userId: ID.adminA1,
  buildingId: ID.buildingA,
  companyId: ID.companyA1,
  role: 'company_admin',
};
const REQUEST = ROWS.access_request!.A1!;
const PASS = ROWS.visitor_pass!.A1!;

/** The number queued, or the SQLSTATE when the database refused. */
async function call(c: pg.PoolClient, sql: string, params: unknown[]): Promise<number | string> {
  await c.query('SAVEPOINT s');
  try {
    return (await c.query(sql, params)).rows[0].n as number;
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT s');
    return (e as { code: string }).code;
  }
}
const tell = (c: pg.PoolClient, user: string, o: { request?: string; template?: string } = {}) =>
  call(c, `SELECT queue_request_message($1,$2,$3,'inbox','email','sms') AS n`, [
    o.request ?? REQUEST,
    user,
    o.template ?? 'request.new',
  ]);
const send = (c: pg.PoolClient, pass = PASS, text: string | null = 'email') =>
  call(c, `SELECT queue_pass_message($1,$2,'sms') AS n`, [pass, text]);

beforeAll(async () => {
  await buildWorld(admin);
  await admin.query(`DELETE FROM notification`); // the fixture rows would count as "told already"
  await admin.query(
    `UPDATE visitor_pass SET visitor_email = 'asha@example.com', visitor_phone = '+910000000009' WHERE id = $1`,
    [PASS],
  );
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end(), worker.end()]);
});

describe('messages about a request', () => {
  it('go to the address in the database, in the request’s building, once', async () => {
    await inContext(app, guardA, async (c) => {
      expect(await tell(c, ID.adminA1)).toBe(3);
      expect(await tell(c, ID.adminA1)).toBe(0);
      await c.query(`SELECT set_config('app.role','building_manager',true)`); // a guard cannot read them
      const { rows } = await c.query(
        `SELECT building_id, channel::text, recipient_address, status::text, body_rendered,
                send_after > now() + interval '90 seconds' AS later
           FROM notification WHERE access_request_id = $1 ORDER BY channel::text`,
        [REQUEST],
      );
      const base = { building_id: ID.buildingA };
      expect(rows).toEqual([
        {
          ...base,
          channel: 'EMAIL',
          recipient_address: 'admin.a1@example.com',
          status: 'QUEUED',
          body_rendered: 'email',
          later: false,
        },
        {
          ...base,
          channel: 'INBOX',
          recipient_address: null,
          status: 'SENT',
          body_rendered: 'inbox',
          later: false,
        },
        {
          ...base,
          channel: 'SMS',
          recipient_address: '+910000000001',
          status: 'QUEUED',
          body_rendered: 'sms',
          later: true,
        },
      ]);
    });
  });

  it('are not queued for someone who cannot answer, or for a request that is no longer open', async () => {
    await inContext(app, guardA, async (c) => {
      for (const who of [ID.adminA2, ID.guardA, ID.mgrB, ID.pa, randomUUID()])
        expect(await tell(c, who)).toBe(0);
    });
    await admin.query(`UPDATE access_request SET status = 'CANCELLED' WHERE id = $1`, [REQUEST]);
    try {
      await inContext(app, guardA, async (c) => expect(await tell(c, ID.adminA1)).toBe(0));
    } finally {
      await admin.query(`UPDATE access_request SET status = 'PENDING' WHERE id = $1`, [REQUEST]);
    }
  });

  it('are refused from another building, from a company admin and with no context', async () => {
    for (const ctx of [mgrB, admin1, {}, { role: 'worker' }, { ...guardA, role: 'worker' }])
      await inContext(app, ctx, async (c) => expect(await tell(c, ID.adminA1)).toBe('42501'));
    await inContext(app, mgrA, async (c) => {
      expect(await tell(c, ID.mgrB, { request: ROWS.access_request!.B1! })).toBe('42501');
      expect(await tell(c, ID.adminA1, { request: randomUUID() })).toBe('42501');
      // escalation is the worker's; another template would be a free choice of text type
      for (const template of ['request.escalated', 'pass.created', 'x'])
        expect(await tell(c, ID.adminA1, { template })).toBe('42501');
    });
  });

  it('escalations come from the worker, with the SMS at once', async () => {
    await admin.query(`UPDATE access_request SET status = 'ESCALATED' WHERE id = $1`, [REQUEST]);
    try {
      await inContext(worker, { role: 'worker' }, async (c) => {
        expect(await tell(c, ID.mgrA, { template: 'request.escalated' })).toBe(3);
        const { rows } = await c.query(
          `SELECT send_after <= now() AS due FROM notification WHERE access_request_id = $1 AND channel = 'SMS'`,
          [REQUEST],
        );
        expect(rows).toEqual([{ due: true }]);
        expect(await tell(c, ID.mgrA, { template: 'x' })).toBe('42501');
      });
    } finally {
      await admin.query(`UPDATE access_request SET status = 'PENDING' WHERE id = $1`, [REQUEST]);
    }
  });
});

describe('messages about a pass', () => {
  it('go to the visitor’s own address, once, from the company or the manager', async () => {
    for (const ctx of [admin1, mgrA])
      await inContext(app, ctx, async (c) => {
        expect(await send(c)).toBe(2);
        expect(await send(c)).toBe(0);
        await c.query(`SELECT set_config('app.role','building_manager',true)`);
        const { rows } = await c.query(
          `SELECT channel::text, recipient_address FROM notification WHERE visitor_pass_id = $1 ORDER BY channel::text`,
          [PASS],
        );
        expect(rows).toEqual([
          { channel: 'EMAIL', recipient_address: 'asha@example.com' },
          { channel: 'SMS', recipient_address: '+910000000009' },
        ]);
      });
  });

  it('are refused for another company, another building, a guard and no context', async () => {
    await inContext(app, admin1, async (c) => {
      expect(await send(c, ROWS.visitor_pass!.A2!)).toBe('42501');
      expect(await send(c, randomUUID())).toBe('42501');
    });
    for (const ctx of [mgrB, guardA, {}])
      await inContext(app, ctx, async (c) => expect(await send(c)).toBe('42501'));
  });

  it('text must be there and of a sensible length', async () => {
    await inContext(app, admin1, async (c) => {
      for (const text of [null, '', 'x'.repeat(2001)])
        expect(await send(c, PASS, text)).toBe('23514');
    });
  });
});
