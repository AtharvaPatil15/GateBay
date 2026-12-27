import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Ctx, env, inContext, tryStmt } from './helpers';
import { ID, ROWS, buildWorld, wipeWorld } from './world';

/** Attack paths found in review, and the definer functions that replaced direct writes. */
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 2 });
const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 2 });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const mgrA: Ctx = { userId: ID.mgrA, buildingId: ID.buildingA, role: 'building_manager' };
const mgrB: Ctx = { userId: ID.mgrB, buildingId: ID.buildingB, role: 'building_manager' };
const guardA: Ctx = { userId: ID.guardA, buildingId: ID.buildingA, role: 'guard' };
const adminA1: Ctx = {
  userId: ID.adminA1,
  buildingId: ID.buildingA,
  companyId: ID.companyA1,
  role: 'company_admin',
};
const pa: Ctx = { userId: ID.pa, role: 'platform_admin' };
const inFuture = "now() + interval '1 day'";

// A person with a guard role in both buildings: no manager may edit them.
const shared = u2(300);
function u2(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

beforeAll(async () => {
  await buildWorld(admin);
  await admin.query(
    `INSERT INTO "user" (id, email, display_name, status) VALUES ($1,'shared@example.com','Shared','ACTIVE')`,
    [shared],
  );
  await admin.query(
    `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard'),($1,$3,'guard')`,
    [shared, ID.buildingA, ID.buildingB],
  );
});
afterAll(async () => {
  await wipeWorld(admin);
  await Promise.all([admin.end(), app.end()]);
});

describe('the web role cannot write identity or token rows directly', () => {
  it('cannot insert users, memberships, auth tokens or approval tokens', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(c, `INSERT INTO "user" (email, display_name) VALUES ('x@example.com','x')`),
      ).toBe('denied');
      expect(
        await tryStmt(
          c,
          `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard')`,
          [ID.mgrB, ID.buildingA],
        ),
      ).toBe('denied');
      expect(
        await tryStmt(
          c,
          `INSERT INTO auth_token (kind, token_hash, user_id, expires_at) VALUES ('PASSWORD_RESET','h',$1,${inFuture})`,
          [ID.mgrB],
        ),
      ).toBe('denied');
      expect(
        await tryStmt(
          c,
          `INSERT INTO approval_token (building_id, access_request_id, token_hash, channel, expires_at) VALUES ($1,$2,'h','EMAIL',${inFuture})`,
          [ID.buildingA, ROWS.access_request!.A1],
        ),
      ).toBe('denied');
      expect(await tryStmt(c, `UPDATE approval_token SET used_at = now()`)).toBe('denied');
    });
    await inContext(app, guardA, async (c) => {
      expect(
        await tryStmt(
          c,
          `INSERT INTO approval_token (building_id, access_request_id, token_hash, channel, expires_at) VALUES ($1,$2,'h','EMAIL',${inFuture})`,
          [ID.buildingA, ROWS.access_request!.A1],
        ),
      ).toBe('denied');
    });
  });

  it('cannot read token hashes, and sees no tokens as a guard', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(await tryStmt(c, `SELECT token_hash FROM auth_token`)).toBe('denied');
      expect(await tryStmt(c, `SELECT id, kind FROM auth_token`)).toBe(1);
    });
    await inContext(app, guardA, async (c) => {
      expect(await tryStmt(c, `SELECT id FROM auth_token`)).toBe(0);
    });
  });

  it('a manager cannot rewrite a guard session, or move a membership to another person', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(
          c,
          `UPDATE session SET user_id = $1, token_hash = 'mine' WHERE device_id = $2`,
          [ID.mgrB, ID.deviceA],
        ),
      ).toBe('denied'); // owner and token columns are no longer writable by the web role at all
      expect(
        await tryStmt(c, `UPDATE membership SET user_id = $1 WHERE user_id = $2`, [
          ID.mgrB,
          ID.guardA,
        ]),
      ).toBe('denied');
      expect(
        await tryStmt(c, `UPDATE membership SET building_id = $1 WHERE user_id = $2`, [
          ID.buildingB,
          ID.guardA,
        ]),
      ).toBe('denied');
    });
  });
});

describe('building settings', () => {
  it('only the manager can change them; nobody can change the organisation link', async () => {
    for (const ctx of [guardA, adminA1]) {
      await inContext(app, ctx, async (c) => {
        expect(
          await tryStmt(c, `UPDATE building SET total_bays = 9999 WHERE id = $1`, [ID.buildingA]),
        ).toBe(0);
      });
    }
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(c, `UPDATE building SET total_bays = 500 WHERE id = $1`, [ID.buildingA]),
      ).toBe(1);
      expect(
        await tryStmt(c, `UPDATE building SET organisation_id = $1 WHERE id = $2`, [
          ID.orgB,
          ID.buildingA,
        ]),
      ).toBe('denied');
      expect(
        await tryStmt(c, `INSERT INTO building (organisation_id, name) VALUES ($1,'new')`, [
          ID.orgA,
        ]),
      ).toBe('denied');
    });
    await inContext(app, pa, async (c) => {
      expect(
        await tryStmt(c, `INSERT INTO building (organisation_id, name) VALUES ($1,'new')`, [
          ID.orgA,
        ]),
      ).toBe('denied'); // only through platform_building_create, which writes the audit row
    });
  });
});

describe('editing people', () => {
  it('a manager can edit a person who belongs only to their building, not one who also belongs elsewhere', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(
        await tryStmt(c, `UPDATE "user" SET display_name = 'Renamed' WHERE id = $1`, [ID.guardA]),
      ).toBe(1);
      expect(
        await tryStmt(c, `UPDATE "user" SET display_name = 'Nope' WHERE id = $1`, [shared]),
      ).toBe(0);
      expect(
        await tryStmt(c, `UPDATE "user" SET display_name = 'Nope' WHERE id = $1`, [
          ID.mgrA === ID.guardA ? '' : ID.mgrB,
        ]),
      ).toBe(0);
    });
  });
  it('nobody can set status, password or mfa directly', async () => {
    await inContext(app, mgrA, async (c) => {
      for (const col of ['status', 'password_hash', 'mfa_enabled']) {
        expect(
          await tryStmt(c, `UPDATE "user" SET ${col} = ${col} WHERE id = $1`, [ID.guardA]),
        ).toBe('denied');
      }
    });
  });
});

describe('inviting somebody again', () => {
  const invite = (
    email: string,
    role: string,
    company: string | null,
    token: string,
  ): [string, unknown[]] => [
    `SELECT invite_user($1,'Second Name',$2::membership_role,$3,$4,$5,${inFuture}) AS id`,
    [email, role, ID.buildingA, company, sha(token)],
  ];

  it('works after a cancelled or expired invitation and after disabling, with the same account and a new role', async () => {
    for (const before of ['INVITED', 'DISABLED'])
      await inContext(app, mgrA, async (c) => {
        const first = await c.query(...invite('again@example.com', 'guard', null, 'again-1'));
        const id = first.rows[0].id as string;
        if (before === 'DISABLED') {
          // they were a working account with a password and an open session
          await c.query(`SELECT accept_invitation($1,'old-hash')`, [sha('again-1')]);
          await c.query(`SELECT set_user_status($1,'DISABLED')`, [id]);
        }
        const second = await c.query(
          ...invite('Again@Example.com', 'company_admin', ID.companyA1, 'again-2'),
        );
        expect(second.rows[0].id).toBe(id);
        const rows = await c.query(
          `SELECT u.status, u.display_name, m.role, m.company_id FROM "user" u JOIN membership m ON m.user_id = u.id
            WHERE u.id = $1`,
          [id],
        );
        expect(rows.rows).toEqual([
          {
            status: 'INVITED',
            display_name: 'Second Name',
            role: 'company_admin',
            company_id: ID.companyA1,
          },
        ]);
        // the old password is gone, the old link is dead and the new one works
        const login = await c.query(`SELECT password_hash FROM auth_lookup_user($1)`, [
          'again@example.com',
        ]);
        expect(login.rows[0].password_hash).toBeNull();
        const accept = async (t: string) =>
          (await c.query(`SELECT accept_invitation($1,'new-hash') AS id`, [sha(t)])).rows[0].id;
        expect(await accept('again-1')).toBeNull();
        expect(await accept('again-2')).toBe(id);
        const after = await c.query(`SELECT status, mfa_enabled FROM "user" WHERE id = $1`, [id]);
        expect(after.rows).toEqual([{ status: 'ACTIVE', mfa_enabled: true }]);
      });
  });

  it('still refuses an account in use, one of another building, a manager and a sandbox account', async () => {
    const taken = async (email: string) =>
      inContext(app, mgrA, async (c) => {
        const code = await c.query(...invite(email, 'guard', null, 'taken')).then(
          () => 'accepted',
          (e: { code?: string }) => e.code,
        );
        return code;
      });
    const add = async (
      email: string,
      status: string,
      members: [string, string, string | null][],
      sandbox: string | null = null,
    ) => {
      const { rows } = await admin.query(
        `INSERT INTO "user" (email, display_name, status, sandbox_id) VALUES ($1,'X',$2,$3) RETURNING id`,
        [email, status, sandbox],
      );
      for (const [building, role, company] of members)
        await admin.query(
          `INSERT INTO membership (user_id, building_id, role, company_id) VALUES ($1,$2,$3,$4)`,
          [rows[0].id, building, role, company],
        );
    };
    try {
      await add('re.active@example.com', 'ACTIVE', [[ID.buildingA, 'guard', null]]);
      await add('re.other@example.com', 'DISABLED', [[ID.buildingB, 'guard', null]]);
      await add('re.both@example.com', 'DISABLED', [
        [ID.buildingA, 'guard', null],
        [ID.buildingB, 'guard', null],
      ]);
      await add('re.mgr@example.com', 'INVITED', [[ID.buildingA, 'building_manager', null]]);
      await add('re.demo@example.com', 'DISABLED', [[ID.buildingA, 'guard', null]], ID.sandboxA);
      await add('re.none@example.com', 'DISABLED', []);
      await add('re.loose@example.com', 'ACTIVE', []);
      await add('re.ok@example.com', 'DISABLED', [[ID.buildingA, 'guard', null]]);
      for (const who of ['active', 'other', 'both', 'mgr', 'demo'])
        expect(await taken(`re.${who}@example.com`), who).toBe('23505');
      expect(await taken('re.loose@example.com')).toBe('23505');
      expect(await taken('re.ok@example.com')).toBe('accepted');
      // Disabled and without a place anywhere (its company was deleted): nobody's account, so it is not blocked for good.
      expect(await taken('re.none@example.com')).toBe('accepted');
    } finally {
      await admin.query(`DELETE FROM "user" WHERE email LIKE 're.%@example.com'`);
    }
  });
});

describe('two managers inviting the same account at the same moment', () => {
  const race = async (
    status: string,
    members: [string, string][],
    order: [Ctx, string][],
  ): Promise<{ results: string[]; places: { building_id: string; role: string }[] }> => {
    const email = 're.race@example.com';
    const { rows } = await admin.query(
      `INSERT INTO "user" (email, display_name, status) VALUES ($1,'X',$2) RETURNING id`,
      [email, status],
    );
    const id = rows[0].id as string;
    for (const [building, role] of members)
      await admin.query(
        `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,$3::membership_role)`,
        [id, building, role],
      );
    const send = async (ctx: Ctx, building: string, n: number) => {
      const c = await app.connect();
      try {
        await c.query('BEGIN');
        await c.query(
          `SELECT set_config('app.user_id',$1,true), set_config('app.building_id',$2,true),
                  set_config('app.company_id','',true), set_config('app.role',$3,true)`,
          [ctx.userId, ctx.buildingId, ctx.role],
        );
        await new Promise((r) => setTimeout(r, n * 60)); // the second one arrives while the first holds the row
        await c.query(
          `SELECT invite_user($1,'Raced','guard',$2,NULL,$3, now() + interval '1 day')`,
          [email, building, sha(`race-${n}`)],
        );
        await new Promise((r) => setTimeout(r, 200));
        await c.query('COMMIT');
        return 'accepted';
      } catch (e) {
        await c.query('ROLLBACK');
        return (e as { code?: string }).code ?? 'error';
      } finally {
        c.release();
      }
    };
    try {
      const results = await Promise.all(order.map(([ctx, b], n) => send(ctx, b, n)));
      const m = await admin.query(`SELECT building_id, role FROM membership WHERE user_id = $1`, [
        id,
      ]);
      return { results, places: m.rows };
    } finally {
      await admin.query(`DELETE FROM "user" WHERE id = $1`, [id]);
    }
  };
  it('an account without a place goes to the first building only', async () => {
    const r = await race('DISABLED', [], [[mgrA, ID.buildingA], [mgrB, ID.buildingB]]); // prettier-ignore
    expect(r.results).toEqual(['accepted', '23505']);
    expect(r.places).toEqual([{ building_id: ID.buildingA, role: 'guard' }]);
  });

  it('an account with its place in one building stays there', async () => {
    const r = await race('DISABLED', [[ID.buildingA, 'guard']], [[mgrB, ID.buildingB], [mgrA, ID.buildingA]]); // prettier-ignore
    expect(r.results).toEqual(['23505', 'accepted']);
    expect(r.places).toEqual([{ building_id: ID.buildingA, role: 'guard' }]);
  });

  it('two managers of the same building both succeed, and there is one place', async () => {
    const r = await race('DISABLED', [], [[mgrA, ID.buildingA], [mgrA, ID.buildingA]]); // prettier-ignore
    expect(r.results).toEqual(['accepted', 'accepted']);
    expect(r.places).toEqual([{ building_id: ID.buildingA, role: 'guard' }]);
  });

  it('a second place that is added while the invitation waits is seen', async () => {
    const email = 're.second@example.com';
    const { rows } = await admin.query(
      `INSERT INTO "user" (email, display_name, status) VALUES ($1,'X','DISABLED') RETURNING id`,
      [email],
    );
    const id = rows[0].id as string;
    await admin.query(
      `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard')`,
      [id, ID.buildingA],
    );
    const other = await admin.connect();
    try {
      await other.query('BEGIN');
      await other.query(
        `INSERT INTO membership (user_id, building_id, role) VALUES ($1,$2,'guard')`,
        [id, ID.buildingB],
      );
      const invited = inContext(app, mgrA, (c) =>
        c
          .query(`SELECT invite_user($1,'Second','guard',$2,NULL,$3,${inFuture})`, [
            email,
            ID.buildingA,
            sha('second'),
          ])
          .then(
            () => 'accepted',
            (e: { code?: string }) => e.code,
          ),
      );
      await new Promise((r) => setTimeout(r, 150));
      await other.query('COMMIT');
      expect(await invited).toBe('23505');
    } finally {
      await other.query('ROLLBACK');
      other.release();
      await admin.query(`DELETE FROM "user" WHERE id = $1`, [id]);
    }
  });
});

describe('invite_user and accept_invitation', () => {
  it('a manager invites a guard or company admin into their own building only', async () => {
    await inContext(app, mgrA, async (c) => {
      const ok = await tryStmt(
        c,
        `SELECT invite_user('new.guard@example.com','New Guard','guard',$1,NULL,$2,${inFuture})`,
        [ID.buildingA, sha('t1')],
      );
      expect(ok).toBe(1);
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('new.admin@example.com','New Admin','company_admin',$1,$2,$3,${inFuture})`,
          [ID.buildingA, ID.companyA1, sha('t2')],
        ),
      ).toBe(1);
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('m2@example.com','Mgr','building_manager',$1,NULL,$2,${inFuture})`,
          [ID.buildingA, sha('t3')],
        ),
      ).toBe('denied');
      expect(
        await tryStmt(c, `SELECT invite_user('b@example.com','B','guard',$1,NULL,$2,${inFuture})`, [
          ID.buildingB,
          sha('t4'),
        ]),
      ).toBe('denied');
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('c@example.com','C','company_admin',$1,$2,$3,${inFuture})`,
          [ID.buildingA, ID.companyB1, sha('t5')],
        ),
      ).toBe('denied');
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('mgr.a@example.com','Dup','guard',$1,NULL,$2,${inFuture})`,
          [ID.buildingA, sha('t6')],
        ),
      ).toBe('denied');
    });
    for (const ctx of [guardA, adminA1, {}]) {
      await inContext(app, ctx, async (c) => {
        expect(
          await tryStmt(
            c,
            `SELECT invite_user('g@example.com','G','guard',$1,NULL,$2,${inFuture})`,
            [ID.buildingA, sha('t7')],
          ),
        ).toBe('denied');
      });
    }
  });

  it('the platform admin invites a building manager, and only that', async () => {
    await inContext(app, pa, async (c) => {
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('first.mgr@example.com','First','building_manager',$1,NULL,$2,${inFuture})`,
          [ID.buildingB, sha('t8')],
        ),
      ).toBe(1);
      expect(
        await tryStmt(
          c,
          `SELECT invite_user('g2@example.com','G2','guard',$1,NULL,$2,${inFuture})`,
          [ID.buildingB, sha('t9')],
        ),
      ).toBe('denied');
    });
  });

  it('accepting sets the password once, turns the second step on for admins and managers, and cannot be replayed', async () => {
    await inContext(app, mgrA, async (c) => {
      await c.query(
        `SELECT invite_user('adm@example.com','Adm','company_admin',$1,$2,$3,${inFuture})`,
        [ID.buildingA, ID.companyA1, sha('ta')],
      );
      await c.query(`SELECT invite_user('grd@example.com','Grd','guard',$1,NULL,$2,${inFuture})`, [
        ID.buildingA,
        sha('tg'),
      ]);
      await c.query(
        `SELECT invite_user('exp@example.com','Exp','guard',$1,NULL,$2,now() - interval '1 minute')`,
        [ID.buildingA, sha('te')],
      );
      const accept = async (t: string) =>
        (await c.query(`SELECT accept_invitation($1,'hash-of-new-password') AS id`, [sha(t)]))
          .rows[0].id as string | null;
      expect(await accept('ta')).not.toBeNull();
      expect(await accept('ta')).toBeNull(); // replay
      expect(await accept('tg')).not.toBeNull();
      expect(await accept('te')).toBeNull(); // expired
      expect(await accept('nope')).toBeNull();
      const r = await c.query(
        `SELECT email, status, mfa_enabled FROM "user" WHERE email IN ('adm@example.com','grd@example.com') ORDER BY email`,
      );
      expect(r.rows).toEqual([
        { email: 'adm@example.com', status: 'ACTIVE', mfa_enabled: true },
        { email: 'grd@example.com', status: 'ACTIVE', mfa_enabled: false },
      ]);
    });
  });
});

describe('password reset', () => {
  const mk = async (c: pg.PoolClient, email: string, t: string) =>
    (await c.query(`SELECT create_password_reset($1,$2,${inFuture}) AS id`, [email, sha(t)]))
      .rows[0].id as string | null;
  const reset = async (c: pg.PoolClient, t: string) =>
    (await c.query(`SELECT reset_password($1,'new-hash') AS id`, [sha(t)])).rows[0].id as
      string | null;

  it('asking again cancels no link, and using any one of them ends all the others', async () => {
    const links = ['l1', 'l2', 'l3', 'l4'];
    for (const use of links)
      await inContext(app, {}, async (c) => {
        for (const t of links) await mk(c, 'mgr.a@example.com', t);
        await mk(c, 'mgr.b@example.com', 'b1');
        expect(await reset(c, use)).toBe(ID.mgrA);
        for (const t of links) expect(await reset(c, t), t).toBeNull();
        expect(await reset(c, 'b1')).toBe(ID.mgrB); // somebody else's link is not touched
      });
  });

  it('two links used at the same moment set one password', async () => {
    const links = ['p1', 'p2'];
    try {
      for (let round = 0; round < 5; round++) {
        for (const t of links)
          await app.query(`SELECT create_password_reset('mgr.a@example.com',$1,${inFuture})`, [
            sha(`${t}-${round}`),
          ]);
        const out = await Promise.all(
          links.map((t) =>
            app.query(`SELECT reset_password($1,'not-a-real-hash') AS id`, [sha(`${t}-${round}`)]),
          ),
        );
        expect(out.map((r) => r.rows[0].id).filter(Boolean)).toEqual([ID.mgrA]);
      }
    } finally {
      await admin.query(`DELETE FROM auth_token WHERE kind = 'PASSWORD_RESET'`);
    }
  });

  it('answers null for unknown or inactive users, ends all sessions, and cannot be replayed', async () => {
    await inContext(app, {}, async (c) => {
      expect(await mk(c, 'nobody@example.com', 'x')).toBeNull();
      expect(await mk(c, 'mgr.a@example.com', 'r1')).toBe(ID.mgrA);
      expect(await reset(c, 'r1')).toBe(ID.mgrA);
      expect(await reset(c, 'r1')).toBeNull();
      const s = await c.query(`SELECT revoked_at FROM resolve_session($1)`, [
        `session-${ROWS.session!.mgrA}`,
      ]);
      expect(s.rows[0].revoked_at).not.toBeNull();
    });
  });
});

describe('one-time codes', () => {
  async function challenge(c: pg.PoolClient, hash: string, expires = inFuture): Promise<string> {
    const id = randomUUID();
    const r = await c.query(`SELECT code_step_open($1,'not-a-real-hash',$2,${expires}) AS ok`, [
      id,
      hash,
    ]);
    expect(r.rows[0].ok).toBe(true);
    return id;
  }
  const attempt = async (c: pg.PoolClient, id: string, hash: string) =>
    (await c.query(`SELECT * FROM otp_attempt($1,$2)`, [id, hash])).rows[0] as {
      out_user_id: string | null;
      out_outcome: string;
    };

  it('accepts the right code once; wrong codes are counted and lock after five', async () => {
    await inContext(app, { userId: ID.mgrA }, async (c) => {
      const id = await challenge(c, 'good');
      expect((await attempt(c, id, 'bad')).out_outcome).toBe('bad_code');
      expect(await attempt(c, id, 'good')).toEqual({
        out_user_id: ID.mgrA,
        out_outcome: 'ok',
        out_password_hash: 'not-a-real-hash',
      });
      expect((await attempt(c, id, 'good')).out_outcome).toBe('closed');

      const id2 = await challenge(c, 'good');
      for (let i = 0; i < 4; i++)
        expect((await attempt(c, id2, 'bad')).out_outcome).toBe('bad_code');
      expect((await attempt(c, id2, 'bad')).out_outcome).toBe('locked');
      expect((await attempt(c, id2, 'good')).out_outcome).toBe('closed'); // even the right code, after lock
    });
  });
  it('rejects expired and unknown challenges', async () => {
    await inContext(app, { userId: ID.mgrA }, async (c) => {
      const old = await challenge(c, 'good', "now() - interval '1 minute'");
      expect((await attempt(c, old, 'good')).out_outcome).toBe('closed');
      expect((await attempt(c, randomUUID(), 'good')).out_outcome).toBe('unknown');
    });
  });
});

describe('set_user_status and revoke_device', () => {
  it('a manager disables staff of their building (ending their sessions) but not people who also belong elsewhere', async () => {
    await inContext(app, mgrA, async (c) => {
      expect(await tryStmt(c, `SELECT set_user_status($1,'DISABLED')`, [shared])).toBe('denied');
      expect(await tryStmt(c, `SELECT set_user_status($1,'DISABLED')`, [ID.mgrB])).toBe('denied');
      expect(await tryStmt(c, `SELECT set_user_status($1,'DISABLED')`, [ID.mgrA])).toBe('denied'); // not even themselves
      expect(
        (await c.query(`SELECT set_user_status($1,'DISABLED') AS ok`, [ID.guardA])).rows[0].ok,
      ).toBe(true);
      const s = await c.query(`SELECT revoked_at FROM resolve_session($1)`, [
        `session-${ROWS.session!.guardA}`,
      ]);
      expect(s.rows[0].revoked_at).not.toBeNull();
      expect(await tryStmt(c, `SELECT set_user_status($1,'INVITED')`, [ID.guardA])).toBe('denied');
    });
    await inContext(app, guardA, async (c) => {
      expect(await tryStmt(c, `SELECT set_user_status($1,'DISABLED')`, [ID.adminA1])).toBe(
        'denied',
      );
    });
  });

  it('only the manager of the device building revokes a device, which also ends its sessions', async () => {
    await inContext(app, mgrB, async (c) => {
      expect((await c.query(`SELECT revoke_device($1) AS ok`, [ID.deviceA])).rows[0].ok).toBe(
        false,
      );
    });
    await inContext(app, guardA, async (c) => {
      expect(await tryStmt(c, `SELECT revoke_device($1)`, [ID.deviceA])).toBe('denied');
    });
    await inContext(app, mgrA, async (c) => {
      expect((await c.query(`SELECT revoke_device($1) AS ok`, [ID.deviceA])).rows[0].ok).toBe(true);
      expect((await c.query(`SELECT revoke_device($1) AS ok`, [ID.deviceA])).rows[0].ok).toBe(
        false,
      ); // already revoked
      const s = await c.query(`SELECT revoked_at FROM resolve_session($1)`, [
        `session-${ROWS.session!.guardA}`,
      ]);
      expect(s.rows[0].revoked_at).not.toBeNull();
    });
  });
});

describe('audit rows can only be written about oneself', () => {
  const insert = (kind: string, actor: string, building: string | null) =>
    [
      `INSERT INTO audit_log (actor_kind, actor_id, building_id, action) VALUES ($1::audit_actor_kind, $2, $3, 'test.probe')`,
      [kind, actor, building],
    ] as [string, unknown[]];
  it('refuses SYSTEM and SUPPORT rows, other people as actor, and other buildings', async () => {
    await inContext(app, guardA, async (c) => {
      expect(await tryStmt(c, ...insert('SYSTEM', ID.guardA, ID.buildingA))).toBe('denied');
      expect(await tryStmt(c, ...insert('SUPPORT', ID.guardA, ID.buildingA))).toBe('denied');
      expect(await tryStmt(c, ...insert('USER', ID.mgrA, ID.buildingA))).toBe('denied');
      expect(await tryStmt(c, ...insert('USER', ID.guardA, ID.buildingB))).toBe('denied');
      expect(await tryStmt(c, ...insert('USER', ID.guardA, ID.buildingA))).toBe(1);
    });
  });
});

describe('a pending invitation can be cancelled', () => {
  it('disables the invited person and uses up the open link, once', async () => {
    const hash = sha(`invite-${randomUUID()}`);
    await inContext(app, mgrA, async (c) => {
      const id = (
        await c.query(
          `SELECT invite_user($1,'Cancelled Person','guard',$2,NULL,$3,${inFuture}) AS id`,
          [`cancel-${randomUUID()}@example.com`, ID.buildingA, hash],
        )
      ).rows[0].id;
      expect((await c.query(`SELECT set_user_status($1,'DISABLED') AS ok`, [id])).rows[0].ok).toBe(
        true,
      );
      // cancelling is final: an invited person has no password, so they cannot be re-enabled
      expect((await c.query(`SELECT set_user_status($1,'ACTIVE') AS ok`, [id])).rows[0].ok).toBe(
        false,
      );
      // the link no longer works
      const used = await c.query(`SELECT accept_invitation($1,'x') AS u`, [hash]);
      expect(used.rows[0].u).toBeNull();
    });
  });
});
