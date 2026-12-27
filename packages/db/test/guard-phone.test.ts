import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext, tryStmt } from './helpers';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/** Known issues 17 and 21, checked in the database itself: the key of a guard session, and what a revoked phone may leave. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 4 });
const guardA: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const mgrA: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const SESSION = ROWS.session!.guardA!;
const HASH = `session-${SESSION}`;
const key = (c: string) => c.repeat(122);

beforeEach(async () => {
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end()]);
});

describe('known issue 17: the key of a guard session', () => {
  const register = (c: pg.PoolClient, session: string, k: string) =>
    c
      .query(`SELECT session_register_key($1, $2) AS r`, [session, k])
      .then((r) => r.rows[0].r as string);

  it('is kept once: the same key again is fine, another key is refused and changes nothing', async () => {
    await inContext(app, guardA, async (c) => {
      expect(await register(c, SESSION, key('a'))).toBe('registered');
      expect(await register(c, SESSION, key('a'))).toBe('same');
      expect(await register(c, SESSION, key('b'))).toBe('taken');
      const r = await c.query(`SELECT proof_key FROM resolve_session($1)`, [HASH]);
      expect(r.rows).toEqual([{ proof_key: key('a') }]);
    });
  });

  it('cannot be changed or cleared by the web role directly', async () => {
    await inContext(app, guardA, async (c) => {
      await register(c, SESSION, key('a'));
      for (const v of [`NULL`, `'${key('b')}'`])
        expect(
          await tryStmt(c, `UPDATE session SET proof_key = ${v} WHERE id = $1`, [SESSION]),
        ).toBe('denied');
    });
  });

  it('is only for a live device session of the caller', async () => {
    const refused = (ctx: Ctx, session: string, k = key('a')) =>
      inContext(app, ctx, (c) => tryStmt(c, `SELECT session_register_key($1, $2)`, [session, k]));
    expect(await refused(mgrA, SESSION)).toBe('denied'); // somebody else's
    expect(await refused(mgrA, ROWS.session!.mgrA!)).toBe('denied'); // no device
    expect(await refused({}, SESSION)).toBe('denied');
    expect(await refused(guardA, SESSION, 'not a key')).toBe('denied');
    await admin.query(`UPDATE session SET revoked_at = now() WHERE id = $1`, [SESSION]);
    expect(await refused(guardA, SESSION)).toBe('denied');
    await admin.query(
      `UPDATE session SET revoked_at = NULL, expires_at = now() - interval '1 second' WHERE id = $1`,
      [SESSION],
    );
    expect(await refused(guardA, SESSION)).toBe('denied');
  });

  it('two browsers at the same moment: exactly one wins', async () => {
    const one = (k: string) =>
      app.connect().then(async (c) => {
        try {
          await c.query('BEGIN');
          await c.query(`SELECT set_config('app.user_id',$1,true)`, [ID.guardA]);
          const r = await register(c, SESSION, k);
          await c.query('COMMIT');
          return r;
        } finally {
          c.release();
        }
      });
    const answers = await Promise.all(['a', 'b', 'c'].map((x) => one(key(x))));
    expect(answers.sort()).toEqual(['registered', 'taken', 'taken']);
  });
});

describe('known issue 21: entries of a phone whose device was revoked', () => {
  const event = (plate: string, more: object = {}) => ({
    id: randomUUID(),
    plate,
    direction: 'IN',
    at: new Date(Date.now() - 3600_000).toISOString(),
    ...more,
  });
  /** With no context at all, as the endpoint calls it. */
  const send = (hash: string, events: unknown) =>
    app
      .query(`SELECT gate_quarantine($1, $2::jsonb) AS r`, [hash, JSON.stringify(events)])
      .then((r) => r.rows[0].r as string);
  const issues = () =>
    admin
      .query(
        `SELECT building_id, device_id, plate_norm, direction FROM gate_sync_issue
          WHERE kind = 'REVOKED_DEVICE' ORDER BY plate_norm`,
      )
      .then((r) => r.rows);
  /** What revoke_device() does, so many hours ago. */
  const revoke = async (hoursAgo = 0) => {
    await admin.query(
      `WITH t AS (SELECT now() - make_interval(hours => $2) AS at),
            d AS (UPDATE guard_device SET revoked_at = t.at FROM t WHERE id = $1)
       UPDATE session SET revoked_at = t.at FROM t WHERE device_id = $1`,
      [ID.deviceA, hoursAgo],
    );
  };

  it('are listed for the manager, with the device and building of the session, and nothing else changes', async () => {
    const counts = () =>
      admin
        .query(
          `SELECT (SELECT count(*) FROM gate_event)::int AS events, (SELECT count(*) FROM vehicle_inside)::int AS inside,
                  (SELECT sum(inside_total) FROM building_occupancy)::int AS total`,
        )
        .then((r) => r.rows[0]);
    await inContext(app, mgrA, async (c) => {
      await c.query(`SELECT revoke_device($1)`, [ID.deviceA]);
      await c.query('COMMIT');
    });
    const before = await counts();
    const away = event('MH12RV0003', { direction: null });
    expect(
      await send(HASH, [event('MH12RV0001'), event('MH12RV0002', { direction: 'OUT' }), away]),
    ).toBe('ok');
    const row = { building_id: ID.buildingA, device_id: ID.deviceA };
    expect(await issues()).toEqual([
      { ...row, plate_norm: 'MH12RV0001', direction: 'IN' },
      { ...row, plate_norm: 'MH12RV0002', direction: 'OUT' },
      { ...row, plate_norm: 'MH12RV0003', direction: null },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('are kept once, however often and however parallel they are sent', async () => {
    await revoke();
    const events = [event('MH12RV0001'), event('MH12RV0002')];
    await Promise.all([send(HASH, events), send(HASH, events), send(HASH, [...events, ...events])]);
    expect(await send(HASH, events)).toBe('ok');
    expect(await issues()).toHaveLength(2);
  });

  it('that already reached the log are not listed again', async () => {
    const { rows } = await admin.query(`SELECT client_event_id FROM gate_event WHERE id = $1`, [
      ROWS.gate_event!.A1,
    ]);
    await revoke();
    expect(await send(HASH, [event('MH12AB1001', { id: rows[0].client_event_id })])).toBe('ok');
    expect(await issues()).toEqual([]);
  });

  it('are refused from a live session, one that ended by itself, or after 72 hours', async () => {
    const e = [event('MH12RV0001')];
    expect(await send(HASH, e)).toBe('refused');
    expect(await send('unknown', e)).toBe('refused');
    expect(await send(`session-${ROWS.session!.mgrA}`, e)).toBe('refused');
    // Signed out an hour before the device was revoked: whoever holds that old cookie gets nothing.
    await revoke();
    await admin.query(`UPDATE session SET revoked_at = now() - interval '1 hour' WHERE id = $1`, [
      SESSION,
    ]);
    expect(await send(HASH, e)).toBe('refused');
    await revoke(73);
    expect(await send(HASH, e)).toBe('refused');
    expect(await issues()).toEqual([]);
    await revoke(71);
    expect(await send(HASH, e)).toBe('ok');
  });

  it('stop at 1000 for one device', async () => {
    await revoke();
    await admin.query(
      `INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm)
       SELECT $1, $2, 'REVOKED_DEVICE', 'MH12RV0000' FROM generate_series(1, 999)`,
      [ID.buildingA, ID.deviceA],
    );
    expect(await send(HASH, [event('MH12RV0001'), event('MH12RV0002')])).toBe('full');
    expect(await send(HASH, [event('MH12RV0003')])).toBe('full');
    expect(await issues()).toHaveLength(1000);
  });

  it('that are malformed or too many are not stored', async () => {
    await revoke();
    await expect(send(HASH, {})).rejects.toThrow(/invalid events/);
    await expect(send(HASH, Array(201).fill(event('MH12RV0001')))).rejects.toThrow(
      /invalid events/,
    );
    expect(await send(HASH, [event('bad plate'), { plate: 'MH12RV0001' }])).toBe('ok');
    expect(await issues()).toEqual([]);
  });
});
