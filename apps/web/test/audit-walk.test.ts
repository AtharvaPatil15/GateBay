import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EncryptedFileStore,
  autoCloseStale,
  createDb,
  escalateAndExpire,
  imageKey,
  retentionApprovalTokens,
  retentionAudit,
  retentionEvents,
  retentionImages,
  retentionImports,
  retentionNotifications,
  retentionRequests,
  retentionSignIn,
  retentionSyncIssues,
  retentionVehicles,
  retentionVisitors,
  type Db,
} from '@gatebay/db';
import { BuildingService } from '../src/server/building';
import { FleetService } from '../src/server/fleet';
import { GateService } from '../src/server/gate';
import { PassService } from '../src/server/passes';
import { RequestService } from '../src/server/requests';
import type { AuthContext } from '../src/server/auth/types';
import { ID, PASSWORD, env, setup, signIn, type Fixture } from './helpers';

/**
 * AC-AUD-2: the whole list of PRD FR-32, one action after the other, each leaving a row that names the right building
 * and the right actor. "Platform support access" is on the list too, but the product has no such access yet (known
 * issue 13), so there is nothing to walk.
 */
let f: Fixture;
let worker: Db;
let dir: string;
let deviceId: string;
let deviceKey: string;
let mgr: AuthContext;
let ca1: AuthContext;
let guard: AuthContext;
let gate: GateService;
let requests: RequestService;
let passes: PassService;
let building: BuildingService;
let fleet: FleetService;

const URL = 'http://localhost:3000';
let n = 0;
const plate = () => `MH12AU${String(1000 + n++)}`;

interface AuditRow {
  action: string;
  building_id: string | null;
  actor_kind: string;
  actor_id: string | null;
}
/** Does something and returns the audit rows it left, oldest first. */
async function trail(act: () => Promise<unknown>): Promise<AuditRow[]> {
  const last = await f.admin.query(`SELECT coalesce(max(id), 0) AS id FROM audit_log`);
  await act();
  const { rows } = await f.admin.query<AuditRow>(
    `SELECT action, building_id, actor_kind, actor_id FROM audit_log WHERE id > $1 ORDER BY id`,
    [last.rows[0].id],
  );
  return rows;
}
const by = (kind: 'USER' | 'DEVICE', actor: string) => (action: string) => ({
  action,
  building_id: ID.buildingA,
  actor_kind: kind,
  actor_id: actor,
});
const system = (action: string) => ({
  action,
  building_id: ID.buildingA,
  actor_kind: 'SYSTEM',
  actor_id: null,
});
const byManager = by('USER', ID.mgrA);
const byAdmin = by('USER', ID.adminA1);
const byGuard = by('USER', ID.guardA);

const event = (direction: 'IN' | 'OUT', p: string) =>
  gate.record(guard, { clientEventId: randomUUID(), gateId: ID.gateA, direction, plate: p });
const ask = async () =>
  (await requests.create(guard, { plate: plate(), companyId: ID.companyA1 })).id;

beforeAll(async () => {
  f = await setup();
  worker = createDb(env('DATABASE_URL_WORKER'), { poolMax: 2 });
  dir = await mkdtemp(join(tmpdir(), 'gatebay-audit-'));
  gate = new GateService(f.db);
  requests = new RequestService(f.db, URL);
  passes = new PassService(f.db, f.config.APP_SECRET, URL);
  building = new BuildingService(f.db);
  fleet = new FleetService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  ca1 = (await signIn(f, 'admin.a1@example.com')).ctx;
  const d = await f.auth.registerDevice(mgr, 'Audit walk phone');
  deviceId = d.deviceId;
  deviceKey = d.key;
  guard = (await signIn(f, 'guard.a@example.com', deviceKey)).ctx;
});
afterAll(async () => {
  await worker.disconnect();
  await f.close();
  await rm(dir, { recursive: true, force: true });
});

describe('every action of FR-32 leaves an audit row with its building and actor', () => {
  it('gate events', async () => {
    const byDevice = by('DEVICE', deviceId);
    const p = plate();
    await fleet.addVehicle(mgr, { plate: p, companyId: ID.companyA1 });
    expect(await trail(() => event('IN', p))).toEqual([byDevice('gate.in')]);
    expect(await trail(() => event('OUT', p))).toEqual([byDevice('gate.out')]);
    const turned = { clientEventId: randomUUID(), gateId: ID.gateA, plate: plate() };
    expect(await trail(() => gate.turnAway(guard, turned))).toEqual([byDevice('gate.turned_away')]);
    const blocked = plate();
    await building.addToBlocklist(mgr, { plate: blocked });
    expect(await trail(() => gate.lookup(guard, { plate: blocked, gateId: ID.gateA }))).toEqual([
      byDevice('gate.denied'),
    ]);
    await event('IN', p);
    await f.admin.query(`DELETE FROM vehicle_inside WHERE plate_norm <> $1`, [p]);
    const later = new Date(Date.now() + 49 * 3600_000);
    expect(await trail(() => autoCloseStale(worker, later))).toEqual([system('gate.auto_close')]);
  });

  it('every step an access request can take', async () => {
    let id = '';
    expect(await trail(async () => (id = await ask()))).toEqual([byGuard('request.created')]);
    expect(await trail(() => requests.decide(ca1, id, true))).toEqual([
      byAdmin('request.approved'),
    ]);
    expect(await trail(() => requests.revoke(mgr, id))).toEqual([byManager('request.revoked')]);
    id = await ask();
    expect(await trail(() => requests.cancel(guard, id))).toEqual([byGuard('request.cancelled')]);

    // An answer from a link has no session: the actor is the person the link was sent to.
    id = await ask();
    const mail = await f.admin.query(
      `SELECT body_rendered FROM notification WHERE access_request_id = $1 AND channel = 'EMAIL'`,
      [id],
    );
    const token = /\/r\/([A-Za-z0-9_-]+)/.exec(mail.rows[0].body_rendered)![1]!;
    expect(await trail(() => requests.decideWithToken(token, false))).toEqual([
      byAdmin('request.declined'),
    ]);

    await f.admin.query(
      `UPDATE access_request SET status = 'CANCELLED' WHERE status IN ('PENDING', 'ESCALATED')`,
    );
    await ask();
    const after = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    expect(await trail(() => escalateAndExpire(worker, URL, after(6)))).toEqual([
      system('request.escalated'),
    ]);
    expect(await trail(() => escalateAndExpire(worker, URL, after(31)))).toEqual([
      system('request.expired'),
    ]);

    // A suspension takes back what the company approved and nobody used.
    id = await ask();
    await requests.decide(ca1, id, true);
    expect(
      await trail(() => fleet.updateCompany(mgr, ID.companyA1, { status: 'SUSPENDED' })),
    ).toEqual([byManager('request.revoked'), byManager('company.updated')]);
    await fleet.updateCompany(mgr, ID.companyA1, { status: 'ACTIVE' });
  });

  it('passes: made and taken back', async () => {
    let id = '';
    expect(
      await trail(async () => {
        const r = await passes.create(ca1, {
          visitorName: 'Audit Visitor',
          validTo: new Date(Date.now() + 3600_000),
        });
        if (!r.existing) id = r.id;
      }),
    ).toEqual([byAdmin('pass.created')]);
    expect(await trail(() => passes.revoke(ca1, id))).toEqual([byAdmin('pass.revoked')]);
  });

  it('sign-in: success, failure and the second step', async () => {
    const email = 'mgr.a@example.com';
    const login = (password: string) =>
      f
        .fresh()
        .login({ email, password })
        .catch(() => null);
    expect(await trail(() => login('not the password'))).toEqual([byManager('auth.login_failed')]);

    const step = await login(PASSWORD);
    if (step?.step !== 'code') throw new Error('expected the second step');
    const code = /code is (\d{6})/.exec(f.mailer.last(email)!.text)![1]!;
    const wrong = code === '000000' ? '000001' : '000000';
    const verify = (c: string) =>
      f.auth.verifyCode({ challengeId: step.challengeId, code: c }).catch(() => null);
    expect(await trail(() => verify(wrong))).toEqual([byManager('auth.code_failed')]);
    expect(await trail(() => verify(code))).toEqual([
      byManager('auth.code_accepted'),
      byManager('auth.login'),
    ]);

    // On a tablet the row says DEVICE, with the person as its actor.
    expect(await trail(() => signIn(f, 'guard.a@example.com', deviceKey))).toEqual([
      by('DEVICE', ID.guardA)('auth.login'),
    ]);
    await f.auth.setStatus(mgr, ID.adminA2, 'DISABLED');
    expect(
      await trail(() =>
        f
          .fresh()
          .login({ email: 'admin.a2@example.com', password: PASSWORD })
          .catch(() => null),
      ),
    ).toEqual([by('USER', ID.adminA2)('auth.login_failed')]);
    await f.auth.setStatus(mgr, ID.adminA2, 'ACTIVE');
  });

  it('sessions and devices that are ended', async () => {
    const email = 'admin.a1@example.com';
    const one = (await signIn(f, email)).ctx;
    expect(await trail(() => f.auth.logout(one))).toEqual([byAdmin('auth.logout')]);
    expect(await trail(() => f.auth.revokeSessions(ca1, 'others'))).toEqual([
      byAdmin('auth.sessions_revoked'),
    ]);
    await f.auth.requestPasswordReset(email);
    const token = /token=([A-Za-z0-9_-]+)/.exec(f.mailer.last(email)!.text)![1]!;
    expect(await trail(() => f.auth.resetPassword(token, PASSWORD))).toEqual([
      byAdmin('auth.password_reset'),
    ]);

    let extra = '';
    expect(
      await trail(async () => (extra = (await f.auth.registerDevice(mgr, 'Spare')).deviceId)),
    ).toEqual([byManager('device.registered')]);
    expect(await trail(() => f.auth.revokeDevice(mgr, extra))).toEqual([
      byManager('device.revoked'),
    ]);
  });

  it('settings, companies, gates and people', async () => {
    const s = await building.getSettings(mgr);
    expect(await trail(() => building.updateSettings(mgr, { ...s, totalBays: 77 }))).toEqual([
      byManager('settings.updated'),
    ]);
    expect(await trail(() => building.addGate(mgr, 'Audit gate'))).toEqual([
      byManager('gate.created'),
    ]);
    const added = (await building.listGates(mgr)).find((g) => g.name === 'Audit gate')!;
    expect(await trail(() => building.renameGate(mgr, added.id, 'Audit gate two'))).toEqual([
      byManager('gate.renamed'),
    ]);
    let company = '';
    expect(
      await trail(async () => {
        company = await fleet.createCompany(mgr, { name: 'Audit Co', bayLimit: 1 });
      }),
    ).toEqual([byManager('company.created')]);
    expect(await trail(() => fleet.updateCompany(mgr, company, { bayLimit: 2 }))).toEqual([
      byManager('company.updated'),
    ]);

    expect(
      await trail(() =>
        f.auth.invite(mgr, { email: 'audit@example.com', displayName: 'A', role: 'guard' }),
      ),
    ).toEqual([byManager('user.invited')]);
    const guardRole = { role: 'guard', companyId: null };
    const adminRole = { role: 'company_admin', companyId: company };
    expect(await trail(() => f.auth.changeMember(mgr, ID.guardA, guardRole, adminRole))).toEqual([
      byManager('membership.changed'),
    ]);
    await f.auth.changeMember(mgr, ID.guardA, adminRole, guardRole);
    expect(await trail(() => f.auth.setStatus(mgr, ID.guardA, 'DISABLED'))).toEqual([
      byManager('user.disabled'),
    ]);
    expect(await trail(() => f.auth.setStatus(mgr, ID.guardA, 'ACTIVE'))).toEqual([
      byManager('user.active'),
    ]);
  });

  it('the blocklist, sync issues and exports', async () => {
    const p = plate();
    expect(await trail(() => building.addToBlocklist(mgr, { plate: p }))).toEqual([
      byManager('blocklist.added'),
    ]);
    const entry = (await building.listBlocklist(mgr)).find((e) => e.plate === p)!;
    expect(await trail(() => building.removeFromBlocklist(mgr, entry.id))).toEqual([
      byManager('blocklist.removed'),
    ]);
    const issue = (await building.listSyncIssues(mgr))[0]!;
    expect(await trail(() => building.resolveSyncIssue(mgr, issue.id))).toEqual([
      byManager('gate.sync_issue.resolved'),
    ]);
    expect(await trail(() => building.exportLog(mgr))).toEqual([byManager('log.exported')]);
  });

  it('retention deletions, one row for each building that lost something', async () => {
    const images = new EncryptedFileStore(dir, f.config.APP_SECRET);
    await f.admin.query(
      `INSERT INTO vehicle (building_id, company_id, plate_norm, active) VALUES ($1,$2,'MH12AU9999',false)`,
      [ID.buildingA, ID.companyA1],
    );
    await f.admin.query(
      `INSERT INTO plate_read (building_id, text_read, created_at) VALUES ($1,'MH12AU9998', now() - interval '5 years')`,
      [ID.buildingA],
    );
    // The fixture photo has a made-up key that the store refuses, so it gets a real one.
    const key = imageKey(ID.buildingA, randomUUID());
    await images.put(key, Buffer.from('a photo'));
    await f.admin.query(
      `UPDATE plate_read SET image_key = $2 WHERE building_id = $1 AND image_key IS NOT NULL`,
      [ID.buildingA, key],
    );
    await f.admin.query(
      `UPDATE visitor_pass SET visitor_phone = '+910000000007' WHERE building_id = $1`,
      [ID.buildingA],
    );
    await f.admin.query(`DELETE FROM vehicle_inside WHERE building_id = $1`, [ID.buildingA]);
    // Years from now everything in the fixture world is old. The order is the worker's, and the audit log goes last.
    const then = new Date(Date.now() + 4 * 365 * 86400_000);
    const inA = (rows: AuditRow[]) => rows.filter((r) => r.building_id === ID.buildingA);
    expect(inA(await trail(() => retentionImages(worker, images, then)))).toEqual([
      system('retention.photos'),
    ]);
    const events = await trail(() => retentionEvents(worker, then));
    expect(inA(events)).toEqual([system('retention.events'), system('retention.plate_reads')]);
    const jobs: [string, (db: Db, now: Date) => Promise<unknown>][] = [
      ['retention.visitors', retentionVisitors],
      ['retention.notifications', retentionNotifications],
      ['retention.vehicles', retentionVehicles],
      ['retention.imports', retentionImports],
      ['retention.approval_links', retentionApprovalTokens],
      ['retention.requests', retentionRequests],
      ['retention.sync_issues', retentionSyncIssues],
    ];
    for (const [action, job] of jobs)
      expect(inA(await trail(() => job(worker, then))), action).toEqual([system(action)]);

    // These two concern no building: sessions belong to a person, and the log covers all buildings.
    const nowhere = (action: string) => ({ ...system(action), building_id: null });
    expect(await trail(() => retentionSignIn(worker, then))).toEqual([
      nowhere('retention.sign_in'),
    ]);
    const c = await f.admin.connect();
    try {
      await c.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_delete');
      await c.query(
        `INSERT INTO audit_log (building_id, actor_kind, action, at) VALUES ($1,'SYSTEM','test.old', now() - interval '25 months')`,
        [ID.buildingA],
      );
    } finally {
      await c.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_delete');
      c.release();
    }
    expect(await trail(() => retentionAudit(worker, env('DATABASE_URL_AUDIT_RETENTION')))).toEqual([
      nowhere('retention.audit'),
    ]);
  });
});
