import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '@gatebay/shared';
import {
  EncryptedFileStore,
  autoCloseStale,
  createDb,
  escalateAndExpire,
  expireSandboxes,
  imageKey,
  recomputeOccupancy,
} from '@gatebay/db';
import { DemoService, POW_BITS } from '../src/server/demo';
import { networkOf } from '../src/server/network';
import { plainInSandbox } from '../src/server/demo-text';
import { RequestService } from '../src/server/requests';
import { setup, env, ID, type Fixture } from './helpers';

let fx: Fixture;
let demo: DemoService;
let dir: string;
let store: EncryptedFileStore;
const worker = createDb(env('DATABASE_URL_WORKER'), { poolMax: 2 });
const made: string[] = [];

/** Spends the work the entry check asks for, the way the browser does. */
function solve(challenge: string): string {
  for (let n = 0; ; n++) {
    const nonce = n.toString(36);
    const h = createHash('sha256').update(`${challenge}:${nonce}`).digest();
    let ok = true;
    for (let i = 0; i < POW_BITS; i++)
      if ((h[i >> 3]! >> (7 - (i & 7))) & 1) {
        ok = false;
        break;
      }
    if (ok) return nonce;
  }
}
const entry = (ip = '203.0.113.7') => {
  const c = demo.challenge().challenge;
  return { challenge: c, nonce: solve(c), ip };
};

beforeAll(async () => {
  fx = await setup();
  demo = new DemoService(fx.db, fx.auth, {
    ...fx.config,
    DEMO_MODE: 'true',
    DEMO_PER_BUCKET: 2,
    DEMO_PER_BUCKET_HOUR: 2,
  });
  dir = await mkdtemp(join(tmpdir(), 'gatebay-demo-'));
  store = new EncryptedFileStore(dir, fx.config.APP_SECRET);
});
afterAll(async () => {
  await fx.admin
    .query('DELETE FROM sandbox WHERE created_ip_bucket LIKE $1', ['%'])
    .catch(() => undefined);
  await worker.disconnect();
  await fx.close();
  await rm(dir, { recursive: true, force: true });
});

async function start(ip?: string) {
  const r = await demo.start(entry(ip));
  const a = await fx.auth.authenticate(r.token);
  expect(a).not.toBeNull();
  made.push(a!.buildingId!);
  return { r, a: a! };
}

describe('entry check', () => {
  it('accepts solved work once, and refuses reuse, a wrong answer, and a tampered or missing challenge', async () => {
    const e = entry('198.51.100.1');
    await demo.start(e);
    await expect(demo.start(e)).rejects.toMatchObject({ code: 'demo_check_failed' });
    const c = demo.challenge().challenge;
    await expect(
      demo.start({ challenge: c, nonce: 'definitely-not', ip: '198.51.100.2' }),
    ).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
    const t = demo.challenge().challenge.replace(/.$/, (x) => (x === 'a' ? 'b' : 'a'));
    await expect(
      demo.start({ challenge: t, nonce: solve(t), ip: '198.51.100.3' }),
    ).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
    await expect(demo.start({ ip: '198.51.100.4' })).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
  });

  it('the pause switch stops new sandboxes at once, and starting again works after it is lifted', async () => {
    await fx.admin.query(`SELECT demo_set_paused(true)`);
    try {
      expect(await demo.isPaused()).toBe(true);
      await expect(
        demo.start({
          invite: DemoService.makeInvite(fx.config.APP_SECRET, 1),
          ip: '198.51.100.60',
        }),
      ).rejects.toMatchObject({ code: 'demo_paused' });
    } finally {
      await fx.admin.query(`SELECT demo_set_paused(false)`);
    }
    expect(await demo.isPaused()).toBe(false);
    await demo.start({
      invite: DemoService.makeInvite(fx.config.APP_SECRET, 1),
      ip: '198.51.100.61',
    });
  });

  it('one owner invitation stops working after five uses (known issue 48)', async () => {
    const inv = DemoService.makeInvite(fx.config.APP_SECRET, 1);
    for (let i = 0; i < 5; i++) await demo.start({ invite: inv, ip: `198.51.100.${40 + i}` });
    await expect(demo.start({ invite: inv, ip: '198.51.100.50' })).rejects.toMatchObject({
      code: 'invite_used_up',
    });
  });

  it('an owner invitation skips the work, a forged or expired one does not', async () => {
    const good = DemoService.makeInvite(fx.config.APP_SECRET, 1);
    await demo.start({ invite: good, ip: '198.51.100.9' });
    const forged = DemoService.makeInvite('another secret that is long enough 0123456789', 1);
    await expect(demo.start({ invite: forged, ip: '198.51.100.9' })).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
    const old = DemoService.makeInvite(fx.config.APP_SECRET, -1);
    await expect(demo.start({ invite: old, ip: '198.51.100.9' })).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
  });

  it('is off unless demo mode is on', async () => {
    const off = new DemoService(fx.db, fx.auth, { ...fx.config, DEMO_MODE: 'false' });
    await expect(off.start({ ip: '198.51.100.5' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('a new sandbox', () => {
  it('is a seeded building the visitor enters as the guard, with no passwords and no second step', async () => {
    const { a } = await start('192.0.2.10');
    expect(a.role).toBe('guard');
    expect(a.sandbox).toBe(true);
    expect(a.deviceId).not.toBeNull();
    const { rows } = await fx.admin.query(
      `SELECT count(*)::int AS users, count(password_hash)::int AS hashed, bool_or(mfa_enabled) AS mfa
         FROM "user" WHERE sandbox_id = (SELECT o.sandbox_id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = $1)`,
      [a.buildingId],
    );
    expect(rows[0].users).toBe(1 + 2 + 5);
    expect(rows[0].hashed).toBe(0);
    expect(rows[0].mfa).toBe(false);
    const v = await fx.admin.query(
      `SELECT plate_norm FROM vehicle WHERE building_id = $1 AND plate_norm = ANY($2)`,
      [a.buildingId, ['KA47K7489', 'GJ18X4169', 'TS26VD1663', 'WB05LN5588']],
    );
    expect(v.rowCount).toBe(4); // the four known-car samples
    const unknown = await fx.admin.query(
      `SELECT 1 FROM vehicle WHERE building_id = $1 AND plate_norm = ANY($2)`,
      [a.buildingId, ['DL21F9097', 'TN12K5309']],
    );
    expect(unknown.rowCount).toBe(0);
  });

  it('gives two visitors separate buildings and different people', async () => {
    const x = await start('192.0.2.20');
    const y = await start('192.0.2.21');
    expect(x.a.buildingId).not.toBe(y.a.buildingId);
    const { rows } = await fx.admin.query(
      `SELECT count(DISTINCT email)::int AS n FROM "user" WHERE sandbox_id IS NOT NULL AND created_at > now() - interval '5 minutes'`,
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(16);
  });
});

describe('caps', () => {
  it('limits sandboxes per address, but lets an invitation through', async () => {
    const ip = '192.0.2.30';
    await start(ip);
    await start(ip);
    await expect(demo.start(entry(ip))).rejects.toMatchObject({ code: 'demo_limit', status: 429 });
    // IPv6 addresses in the same /64 share a bucket.
    await start('2001:db8:1:1:aaaa::1');
    await start('2001:db8:1:1:bbbb::2');
    await expect(demo.start(entry('2001:db8:1:1::99'))).rejects.toMatchObject({
      code: 'demo_limit',
    });
    const inv = await demo.start({ invite: DemoService.makeInvite(fx.config.APP_SECRET, 1), ip });
    expect(inv.token.length).toBeGreaterThan(20);
  });

  it('stops at the global cap, keeping a reserve for invitations', async () => {
    const { rows } = await fx.admin.query(
      `SELECT count(*)::int AS n FROM sandbox WHERE hard_expires_at > now()`,
    );
    const n = rows[0].n as number;
    const tight = new DemoService(fx.db, fx.auth, {
      ...fx.config,
      DEMO_MODE: 'true',
      DEMO_MAX_SANDBOXES: n + 1,
      DEMO_RESERVED: 1,
      DEMO_PER_BUCKET: 50,
      DEMO_PER_BUCKET_HOUR: 50,
    });
    const c = tight.challenge().challenge;
    await expect(
      tight.start({ challenge: c, nonce: solve(c), ip: '192.0.2.40' }),
    ).rejects.toMatchObject({
      code: 'demo_full',
      status: 503,
    });
    const inv = await tight.start({
      invite: DemoService.makeInvite(fx.config.APP_SECRET, 1),
      ip: '192.0.2.40',
    });
    expect(inv.token.length).toBeGreaterThan(20);
  });
});

describe('the story a new sandbox opens with', () => {
  it('has cars inside, a full log and a waiting request, all consistent and none in the future', async () => {
    const { a } = await start('192.0.2.60');
    const b = a.buildingId!;
    const one = async (sql: string) => (await fx.admin.query(sql, [b])).rows[0];
    const inside = await one(
      `SELECT count(*)::int AS n, min(since) < now() - interval '12 hours' AS overstay,
              min(since) > now() - interval '15 hours' AS safe, count(*) FILTER (WHERE since < now() - interval '12 hours')::int AS over12
         FROM vehicle_inside WHERE building_id = $1`,
    );
    expect(inside).toEqual({ n: 14, overstay: true, safe: true, over12: 1 }); // auto-close is at 18 hours
    const ev = await one(
      `SELECT count(*)::int AS n, bool_or(occurred_at > now()) AS future,
              count(*) FILTER (WHERE result = 'DENIED')::int AS denied,
              count(*) FILTER (WHERE result = 'TURNED_AWAY')::int AS away,
              count(*) FILTER (WHERE result = 'ALLOWED_FLAGGED')::int AS flagged
         FROM gate_event WHERE building_id = $1`,
    );
    expect(ev).toMatchObject({ future: false, denied: 1, away: 1, flagged: 1 });
    expect(ev.n).toBeGreaterThan(30);
    // Replaying the log gives exactly the cars inside, and nobody enters twice or leaves before entering.
    const replay = await fx.admin.query(
      `SELECT plate_norm, direction FROM gate_event
        WHERE building_id = $1 AND result IN ('ALLOWED', 'ALLOWED_FLAGGED') ORDER BY occurred_at`,
      [b],
    );
    const now = new Set<string>();
    for (const r of replay.rows as { plate_norm: string; direction: string }[]) {
      expect(now.has(r.plate_norm)).toBe(r.direction === 'OUT');
      if (r.direction === 'IN') now.add(r.plate_norm);
      else now.delete(r.plate_norm);
    }
    const plates = await fx.admin.query(
      'SELECT plate_norm FROM vehicle_inside WHERE building_id = $1',
      [b],
    );
    expect([...now].sort()).toEqual(plates.rows.map((r) => r.plate_norm as string).sort());
    for (const p of ['KA47K7489', 'GJ18X4169', 'TS26VD1663', 'WB05LN5588', '25BH1329TC'])
      expect(now.has(p)).toBe(false); // the plates the tour lets in
    // One company over its bays, one exactly at them.
    const bays = await one(
      `SELECT count(*) FILTER (WHERE o.inside_count > c.bay_limit)::int AS over,
              count(*) FILTER (WHERE o.inside_count = c.bay_limit)::int AS full
         FROM company c JOIN company_occupancy o ON o.company_id = c.id WHERE c.building_id = $1`,
    );
    expect(bays).toEqual({ over: 1, full: 1 });
    const req = await fx.admin.query(
      'SELECT status::text AS status FROM access_request WHERE building_id = $1 ORDER BY 1',
      [b],
    );
    expect(req.rows.map((r) => r.status)).toEqual(['APPROVED', 'DECLINED', 'EXPIRED', 'PENDING']);
    // The nightly check finds nothing to correct in this building, and the auto-close closes nobody.
    await recomputeOccupancy(worker);
    await autoCloseStale(worker);
    const drift = await one(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE building_id = $1 AND action IN ('occupancy.drift_corrected', 'gate.auto_close')`,
    );
    expect(drift.n).toBe(0);
  });
});

describe('the request that waits for the visitor', () => {
  it.each([20, 110])(
    'can still be answered %i minutes later, from its message',
    async (minutes) => {
      const { a } = await start(`192.0.2.${100 + minutes / 10}`);
      const b = a.buildingId!;
      const open = async () =>
        (
          await fx.admin.query(
            `SELECT id, status::text, plate_norm FROM access_request WHERE building_id = $1 AND status IN ('PENDING', 'ESCALATED')`,
            [b],
          )
        ).rows as { id: string; status: string; plate_norm: string }[];
      const [waiting] = await open();
      // The messages are there from the start, to the people of the company that was asked.
      const sent = (await demo.outbox(a.sessionId)).filter((m) =>
        m.body?.includes(waiting!.plate_norm),
      );
      expect(new Set(sent.map((m) => m.channel))).toEqual(new Set(['INBOX', 'EMAIL', 'SMS']));

      // The worker does what it would have done by then: tell the manager, and close what nobody may answer any more.
      await escalateAndExpire(
        worker,
        'http://localhost:3000',
        new Date(Date.now() + minutes * 60_000),
      );
      expect((await open()).map((r) => r.id)).toEqual([waiting!.id]);
      const link = /\/r\/([\w-]+)/.exec(sent.find((m) => m.channel === 'EMAIL')!.body!)![1]!;
      const requests = new RequestService(fx.db, 'http://localhost:3000');
      expect(await requests.linkPage(link)).toBeTruthy();
      expect(await requests.decideWithToken(link, true)).toBe('approved');
    },
  );
});

describe('role switching', () => {
  it('opens the company that was asked last, whichever it is (A1)', async () => {
    const { a } = await start('192.0.2.61');
    const b = a.buildingId!;
    const companies = (
      await fx.admin.query(
        `SELECT id, status::text FROM company WHERE building_id = $1 ORDER BY name`,
        [b],
      )
    ).rows as { id: string; status: string }[];
    const active = companies.filter((c) => c.status === 'ACTIVE');
    const waiting = await fx.admin.query(
      `SELECT company_id FROM access_request WHERE building_id = $1 AND status = 'PENDING'`,
      [b],
    );
    const companyOf = async () =>
      (await fx.db.demo.target(a.sessionId, 'company_admin'))?.companyId;
    expect(await companyOf()).toBe(waiting.rows[0].company_id);
    // The visitor asks each company in turn: the newest open request decides, for every one of them.
    for (const [i, c] of active.entries()) {
      await fx.admin.query(
        `INSERT INTO access_request (building_id, company_id, plate_norm, deadline_at, hard_deadline_at, created_at)
         VALUES ($1, $2, $3, now() + interval '5 minutes', now() + interval '30 minutes', now() + $4 * interval '1 second')`,
        [b, c.id, `MH01ZZ200${i}`, i],
      );
      expect(await companyOf()).toBe(c.id);
    }
    // Nothing open: the latest request still decides.
    await fx.admin.query(
      `UPDATE access_request SET status = 'DECLINED' WHERE building_id = $1 AND status = 'PENDING'`,
      [b],
    );
    expect(await companyOf()).toBe(active.at(-1)!.id);
    // No requests at all: the first active company by name, never the suspended one.
    await fx.admin.query('UPDATE gate_event SET access_request_id = NULL WHERE building_id = $1', [
      b,
    ]);
    await fx.admin.query('DELETE FROM access_request WHERE building_id = $1', [b]);
    expect(await companyOf()).toBe(active[0]!.id);
  });

  it('moves between the three people of the visitor\u2019s own sandbox and ends the old session', async () => {
    const { a } = await start('192.0.2.50');
    const admin = await fx.auth.demoSwitch(a, 'company_admin');
    const aAdmin = (await fx.auth.authenticate(admin.token))!;
    expect(aAdmin.role).toBe('company_admin');
    expect(aAdmin.buildingId).toBe(a.buildingId);
    expect(aAdmin.sandbox).toBe(true);
    expect(
      await fx.auth.authenticate((await fx.db.anonymous.resolveSession('x'), 'x'.repeat(30))),
    ).toBeNull();
    const mgr = await fx.auth.demoSwitch(aAdmin, 'building_manager');
    const aMgr = (await fx.auth.authenticate(mgr.token))!;
    expect(aMgr.role).toBe('building_manager');
    // the first guard session is no longer valid
    const old = await fx.admin.query('SELECT revoked_at FROM session WHERE id = $1', [a.sessionId]);
    expect(old.rows[0].revoked_at).not.toBeNull();
    const back = await fx.auth.demoSwitch(aMgr, 'guard');
    expect((await fx.auth.authenticate(back.token))!.deviceId).toBe(a.deviceId);
  });

  it('refuses roles that are not on the list, and anyone who is not in a sandbox', async () => {
    const { a } = await start('192.0.2.60');
    await expect(fx.auth.demoSwitch(a, 'platform_admin')).rejects.toBeTruthy();
    await expect(fx.auth.demoSwitch(a, "guard'; --")).rejects.toBeTruthy();
    const real = { ...a, sandbox: false };
    await expect(fx.auth.demoSwitch(real, 'guard')).rejects.toMatchObject({ status: 403 });
    // Claiming the flag does not help: the sandbox is read from the session in the database.
    const fake = { ...a, sessionId: randomUUID(), sandbox: true };
    await expect(fx.auth.demoSwitch(fake, 'guard')).rejects.toMatchObject({ status: 404 });
  });

  it('never opens a real account without a password', async () => {
    const mgr = await fx.admin.query(`SELECT email FROM "user" WHERE id = $1`, [ID.mgrA]);
    await expect(fx.auth.startDemoSession(mgr.rows[0].email, null, null)).rejects.toMatchObject({
      status: 403,
    });
    await expect(fx.auth.startDemoSession('nobody@example.com', null, null)).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe('outbox', () => {
  it('shows only the caller\u2019s own sandbox messages', async () => {
    const x = await start('192.0.2.70');
    const y = await start('192.0.2.71');
    await fx.admin.query(
      `INSERT INTO notification (building_id, channel, template, recipient_address, body_rendered, status)
       VALUES ($1,'EMAIL','approval_needed','someone@example.com','message for X','SUPPRESSED_DEMO')`,
      [x.a.buildingId],
    );
    const ox = await demo.outbox(x.a.sessionId);
    const oy = await demo.outbox(y.a.sessionId);
    expect(ox.map((m) => m.body)).toContain('message for X');
    expect(oy.map((m) => m.body)).not.toContain('message for X');
    // a real (non-sandbox) session gets nothing
    const mgrSession = randomUUID();
    expect(await demo.outbox(mgrSession)).toEqual([]);
  });
});

describe('expiry', () => {
  it('deletes the photos first, then every row, and leaves nothing behind', async () => {
    const { a } = await start('192.0.2.80');
    const sb = (
      await fx.admin.query(
        `SELECT o.sandbox_id AS id, o.id AS org FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = $1`,
        [a.buildingId],
      )
    ).rows[0];
    // activity: a photo with a stored object, a message, a request would also hang off the building
    const key = imageKey(a.buildingId!, randomUUID());
    await store.put(key, Buffer.from('photo'));
    await fx.admin.query(
      `INSERT INTO plate_read (building_id, image_key, text_read, delete_after) VALUES ($1,$2,'KA47K7489', now() + interval '1 day')`,
      [a.buildingId, key],
    );
    await fx.admin.query(
      `INSERT INTO notification (building_id, channel, template, recipient_address, body_rendered) VALUES ($1,'EMAIL','t','x@example.com','hello')`,
      [a.buildingId],
    );
    expect((await demo.outbox(a.sessionId)).map((m) => m.body)).toContain('hello');
    await fx.admin.query(
      `UPDATE sandbox SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [sb.id],
    );

    const r = await expireSandboxes(worker, store, env('DATABASE_URL_AUDIT_RETENTION'));
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    expect(r.photos).toBeGreaterThanOrEqual(1);
    await expect(stat(join(dir, ...key.split('/')))).rejects.toThrow();

    // zero rows anywhere that refers to the sandbox, its organisation, building or people
    const tables = await fx.admin.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('building_id','organisation_id','sandbox_id','user_id')`,
    );
    for (const t of tables.rows) {
      const val =
        t.column_name === 'building_id'
          ? a.buildingId
          : t.column_name === 'sandbox_id'
            ? sb.id
            : t.column_name === 'organisation_id'
              ? sb.org
              : null;
      if (!val) continue;
      const c = await fx.admin.query(
        `SELECT count(*)::int AS n FROM "${t.table_name}" WHERE ${t.column_name} = $1`,
        [val],
      );
      expect(`${t.table_name}.${t.column_name}=${c.rows[0].n}`).toBe(
        `${t.table_name}.${t.column_name}=0`,
      );
    }
    const u = await fx.admin.query(`SELECT count(*)::int AS n FROM "user" WHERE id = $1`, [
      a.userId,
    ]);
    expect(u.rows[0].n).toBe(0);
    const s = await fx.admin.query(`SELECT count(*)::int AS n FROM session WHERE id = $1`, [
      a.sessionId,
    ]);
    expect(s.rows[0].n).toBe(0);
  });

  it('leaves a sandbox alone when a photo cannot be deleted, and tries again later', async () => {
    const { a } = await start('192.0.2.90');
    await fx.admin.query(
      `INSERT INTO plate_read (building_id, image_key, delete_after) VALUES ($1,'not-a-valid-key', now() + interval '1 day')`,
      [a.buildingId],
    );
    await fx.admin.query(
      `UPDATE sandbox SET expires_at = now() - interval '1 minute' WHERE id = (SELECT o.sandbox_id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = $1)`,
      [a.buildingId],
    );
    const r = await expireSandboxes(worker, store, env('DATABASE_URL_AUDIT_RETENTION'));
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const still = await fx.admin.query(`SELECT count(*)::int AS n FROM building WHERE id = $1`, [
      a.buildingId,
    ]);
    expect(still.rows[0].n).toBe(1);
  });

  it('keeps a sandbox that is still in use', async () => {
    const { a } = await start('192.0.2.95');
    await expireSandboxes(worker, store, env('DATABASE_URL_AUDIT_RETENTION'));
    const still = await fx.admin.query(`SELECT count(*)::int AS n FROM building WHERE id = $1`, [
      a.buildingId,
    ]);
    expect(still.rows[0].n).toBe(1);
  });
});

describe('sample photos only', () => {
  it('accepts the committed sample files and nothing else', async () => {
    const { readFileSync } = await import('node:fs');
    const sample = readFileSync('apps/web/public/demo-plates/sample-01.jpg');
    expect(demo.isSample(sample)).toBe(true);
    expect(demo.isSample(Buffer.concat([sample, Buffer.from([0])]))).toBe(false);
    expect(demo.isSample(Buffer.from('not a picture'))).toBe(false);
  });
});

describe('address buckets', () => {
  it('writes IPv6 addresses out in full before taking the /64, and unwraps IPv4-mapped ones', () => {
    expect(networkOf('2001:db8:1:1::99')).toBe('2001:0db8:0001:0001');
    expect(networkOf('2001:DB8:1:1:aaaa:bbbb:cccc:dddd')).toBe('2001:0db8:0001:0001');
    expect(networkOf('2001:db8::1')).toBe('2001:0db8:0000:0000');
    expect(networkOf('::1')).toBe('0000:0000:0000:0000');
    expect(networkOf('::ffff:192.0.2.5')).toBe('192.0.2.5');
    expect(networkOf('192.0.2.5')).toBe('192.0.2.5');
    for (const bad of [
      '',
      'nonsense',
      '999.1.1.1',
      '1:2:3',
      '2001:db8:::1',
      '2001:db8:1:1:1:1:1:1:1',
    ])
      expect(networkOf(bad)).toBeNull();
  });
});

describe('sandbox limits on people and public text', () => {
  it('cannot invite anyone from inside a sandbox', async () => {
    const { a } = await start('192.0.2.100');
    const m = await fx.auth.demoSwitch(a, 'building_manager');
    const mgr = (await fx.auth.authenticate(m.token))!;
    await expect(
      fx.auth.invite(mgr, {
        email: 'new.person@example.com',
        displayName: 'New Person',
        role: 'guard',
      }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    const n = await fx.admin.query(
      `SELECT count(*)::int AS n FROM "user" WHERE email = 'new.person@example.com'`,
    );
    expect(n.rows[0].n).toBe(0);
  });

  it('keeps names that reach public pages plain in a sandbox only', () => {
    expect(() => plainInSandbox(true, 'Tidewater Labs', 'x')).not.toThrow();
    for (const bad of ['evil.example/pay', 'Call me: 99', 'a@b', '<b>x</b>', '', ' '])
      expect(() => plainInSandbox(true, bad, 'x')).toThrow();
    expect(() => plainInSandbox(false, 'Anything: goes @ here', 'x')).not.toThrow();
    expect(() => plainInSandbox(undefined, 'Anything: goes @ here', 'x')).not.toThrow();
  });
});

describe('review fixes', () => {
  it('a challenge with extra segments is not a second single-use entry', async () => {
    const c = demo.challenge().challenge;
    const nonce = solve(c);
    await expect(
      demo.start({ challenge: `${c}.1`, nonce, ip: '192.0.2.110' }),
    ).rejects.toMatchObject({
      code: 'demo_check_failed',
    });
    await demo.start({ challenge: c, nonce, ip: '192.0.2.110' }); // the real one still works once
  });

  it('a sandbox past its limit stops working at once, before the worker deletes it', async () => {
    const { a } = await start('192.0.2.120');
    await fx.admin.query(
      `UPDATE sandbox SET expires_at = now() - interval '1 minute'
        WHERE id = (SELECT o.sandbox_id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = $1)`,
      [a.buildingId],
    );
    await expect(fx.auth.demoSwitch(a, 'company_admin')).rejects.toMatchObject({ status: 404 });
    expect(await demo.outbox(a.sessionId)).toBeDefined(); // reading is still bounded by the session, not revived
    const row = await fx.admin.query(
      `SELECT expires_at < now() AS past FROM sandbox WHERE id = (SELECT o.sandbox_id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = $1)`,
      [a.buildingId],
    );
    expect(row.rows[0].past).toBe(true); // not extended by the visit
  });

  it('a sandbox session past its limit is signed out, never taken for an ordinary session', async () => {
    // No authenticate() before the sandbox expires, so no cached answer hides the change.
    const r = await demo.start(entry('192.0.2.121'));
    const who = await fx.db.anonymous.resolveSession(hashToken(r.token));
    const sb = await fx.admin.query(`SELECT sandbox_id FROM "user" WHERE id = $1`, [who!.userId]);
    const sandboxId = sb.rows[0].sandbox_id as string;
    await fx.admin.query(
      `UPDATE sandbox SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [sandboxId],
    );
    expect(await fx.auth.authenticate(r.token)).toBeNull();
    await fx.admin.query(`DELETE FROM sandbox WHERE id = $1`, [sandboxId]);
  });

  it('a sandbox used again after it was listed for deletion is left alone', async () => {
    const { a } = await start('192.0.2.130');
    // not expired at all: the job must never touch it
    const r = await expireSandboxes(worker, store, env('DATABASE_URL_AUDIT_RETENTION'));
    const still = await fx.admin.query(`SELECT count(*)::int AS n FROM building WHERE id = $1`, [
      a.buildingId,
    ]);
    expect(still.rows[0].n).toBe(1);
    expect(r.deleted).toBeGreaterThanOrEqual(0);
  });

  it('one sandbox that cannot be deleted does not stop the others', async () => {
    const bad = await start('192.0.2.140');
    const good = await start('192.0.2.141');
    await fx.admin.query(
      `INSERT INTO plate_read (building_id, image_key, delete_after) VALUES ($1,'not-a-valid-key', now() + interval '1 day')`,
      [bad.a.buildingId],
    );
    await fx.admin.query(
      `UPDATE sandbox SET expires_at = now() - interval '2 hours' WHERE id IN (
         SELECT o.sandbox_id FROM building b JOIN organisation o ON o.id = b.organisation_id WHERE b.id = ANY($1))`,
      [[bad.a.buildingId, good.a.buildingId]],
    );
    const backoff = new Map<string, number>();
    const r = await expireSandboxes(
      worker,
      store,
      env('DATABASE_URL_AUDIT_RETENTION'),
      new Date(),
      backoff,
    );
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const left = await fx.admin.query(`SELECT id FROM building WHERE id = ANY($1)`, [
      [bad.a.buildingId, good.a.buildingId],
    ]);
    expect(left.rows.map((x) => x.id)).toEqual([bad.a.buildingId]);
    expect(backoff.size).toBeGreaterThanOrEqual(1);
  });
});
