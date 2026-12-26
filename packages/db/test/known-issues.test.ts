import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext, tryStmt } from './helpers';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/** Fixes for known issues 11, 16 and 32, checked in the database itself. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const mgrA: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };

beforeAll(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end()]);
});

describe('known issue 11: when a vehicle was switched off', () => {
  it('is kept by the database and cleared again on reactivation', async () => {
    await inContext(app, mgrA, async (c) => {
      const id = ROWS.vehicle!.A1;
      const at = async () =>
        (await c.query(`SELECT deactivated_at FROM vehicle WHERE id=$1`, [id])).rows[0]
          .deactivated_at as Date | null;
      expect(await at()).toBeNull();
      await c.query(`UPDATE vehicle SET active=false WHERE id=$1`, [id]);
      expect(await at()).toBeInstanceOf(Date);
      await c.query(`UPDATE vehicle SET active=true WHERE id=$1`, [id]);
      expect(await at()).toBeNull();
    });
  });
});

describe('known issue 16: membership changes leave an audit row', () => {
  // Audit rows of other test files stay, so only those of this transaction count: they carry its start time.
  const rows = (c: pg.PoolClient, action: string) =>
    c
      .query(`SELECT actor_id, subject_id, detail FROM audit_log WHERE action=$1 AND at=now()`, [
        action,
      ])
      .then((r) => r.rows);

  it('records who moved a company admin; direct SQL cannot do it at all', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(c, `UPDATE membership SET company_id=$1 WHERE user_id=$2`, [
          ID.companyA2,
          ID.adminA1,
        ]),
      ).toBe('denied');
      await c.query(`SELECT change_membership($1,'company_admin',$2,'company_admin',$3)`, [
        ID.adminA1,
        ID.companyA1,
        ID.companyA2,
      ]);
      const r = await rows(c, 'membership.changed');
      expect(r).toHaveLength(1);
      expect(r[0].actor_id).toBe(ID.mgrA);
      expect(r[0].subject_id).toBe(ID.adminA1);
      expect(r[0].detail.company_to).toBe(ID.companyA2);
    });
  });

  it('records a removal', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(await tryStmt(c, `DELETE FROM membership WHERE user_id=$1`, [ID.guardA])).toBe(1);
      const r = await rows(c, 'membership.removed');
      expect(r).toHaveLength(1);
      expect(r[0].subject_id).toBe(ID.guardA);
    });
  });
});

describe('known issue 32: the web role may only mark a notification read', () => {
  it('cannot create one for anybody, not even in its own building', async () => {
    for (const ctx of [
      mgrA,
      { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' },
      {
        userId: ID.adminA1,
        buildingId: ID.buildingA,
        companyId: ID.companyA1,
        role: 'company_admin',
      },
    ])
      await inContext(app, ctx, async (c) => {
        expect(
          await tryStmt(
            c,
            `INSERT INTO notification (building_id, channel, recipient_address, template, body_rendered)
             VALUES ($1,'EMAIL','anyone@example.com','x','text')`,
            [ID.buildingA],
          ),
        ).toBe('denied');
        expect(await tryStmt(c, `DELETE FROM notification`)).toBe('denied');
      });
  });

  it('cannot rewrite the text, address or status of a notification', async () => {
    const n = (
      await admin.query(
        `INSERT INTO notification (building_id, user_id, channel, template, body_rendered, status)
         VALUES ($1,$2,'INBOX','test','body','SENT') RETURNING id`,
        [ID.buildingA, ID.mgrA],
      )
    ).rows[0].id as string;
    await inContext(app, mgrA, async (c) => {
      expect(await tryStmt(c, `UPDATE notification SET body_rendered='x' WHERE id=$1`, [n])).toBe(
        'denied',
      );
      expect(await tryStmt(c, `UPDATE notification SET status='QUEUED' WHERE id=$1`, [n])).toBe(
        'denied',
      );
      expect(await tryStmt(c, `UPDATE notification SET read_at=now() WHERE id=$1`, [n])).toBe(1);
    });
  });
});

describe('known issue 26: a company with counted vehicles inside can be deleted', () => {
  it('keeps the history and the vehicle, and only the company goes', async () => {
    const co = '00000000-0000-4000-8000-000000000990';
    await admin.query(
      `INSERT INTO company (id, building_id, name, status) VALUES ($1,$2,'Doomed Ltd','ACTIVE')`,
      [co, ID.buildingA],
    );
    const ev = (
      await admin.query(
        `INSERT INTO gate_event (client_event_id, building_id, gate_id, plate_norm, direction, result, reason_code, occurred_at, company_id, company_counted)
         VALUES (gen_random_uuid(), $1, $2, 'MH12DL0001', 'IN', 'ALLOWED', 'REG_ACTIVE_OK', now(), $3, true) RETURNING id`,
        [ID.buildingA, ID.gateA, co],
      )
    ).rows[0].id as string;
    await admin.query(
      `INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, since, company_id, company_counted)
       VALUES ($1,'MH12DL0001',$2,now(),$3,true)`,
      [ID.buildingA, ev, co],
    );
    await admin.query(`DELETE FROM company WHERE id=$1`, [co]);
    const v = await admin.query(
      `SELECT company_id, company_counted FROM vehicle_inside WHERE plate_norm='MH12DL0001'`,
    );
    expect(v.rows).toEqual([{ company_id: null, company_counted: true }]);
    await admin.query(`DELETE FROM vehicle_inside WHERE plate_norm='MH12DL0001'`);
  });
});

describe('known issue 48: invitation uses are counted in the database', () => {
  it('allows the set number of uses, then refuses, and the web role cannot read the table', async () => {
    const h = `test-invite-${Date.now()}`;
    const use = async () =>
      (await app.query(`SELECT demo_use_invite($1, 3) AS ok`, [h])).rows[0].ok as boolean;
    expect([await use(), await use(), await use(), await use()]).toEqual([true, true, true, false]);
    await expect(app.query(`SELECT * FROM demo_invite_use`)).rejects.toThrow(/permission denied/);
    await admin.query(`DELETE FROM demo_invite_use WHERE invite_hash=$1`, [h]);
  });
});

describe('known issue 41: the demo pause switch', () => {
  it('can be read by the web role but only flipped by the migration role', async () => {
    expect((await app.query(`SELECT demo_is_paused() AS p`)).rows[0].p).toBe(false);
    await expect(app.query(`SELECT demo_set_paused(true)`)).rejects.toThrow(/permission denied/);
    await expect(app.query(`SELECT * FROM demo_control`)).rejects.toThrow(/permission denied/);
  });
});
