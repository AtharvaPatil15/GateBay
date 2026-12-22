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
  const rows = (c: pg.PoolClient, action: string) =>
    c
      .query(`SELECT actor_id, subject_id, detail FROM audit_log WHERE action=$1`, [action])
      .then((r) => r.rows);

  it('records who moved a company admin, even through direct SQL', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(c, `UPDATE membership SET company_id=$1 WHERE user_id=$2`, [
          ID.companyA2,
          ID.adminA1,
        ]),
      ).toBe(1);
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
