import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedFileStore } from '@gatebay/db';
import { AppError } from '@gatebay/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/server/auth/types';
import { BuildingService } from '../src/server/building';
import { GateService } from '../src/server/gate';
import { PlateService } from '../src/server/plates';
import { ID, setup, signIn, type Fixture } from './helpers';

/** A plate photo, the gate event it led to, and who may look at it (known issue 37). */
let f: Fixture;
let dir: string;
let store: EncryptedFileStore;
let gate: GateService;
let building: BuildingService;
let plates: PlateService;
let guard: AuthContext;
let mgr: AuthContext;
let mgrB: AuthContext;
let admin1: AuthContext;
let jpeg: Buffer;
let n = 0;

const newPlate = () => `MH12PH${String(1000 + n++)}`;
const event = (plate: string, extra = {}) => ({
  clientEventId: randomUUID(),
  gateId: ID.gateA,
  plate,
  ...extra,
});
const eventId = async (clientEventId: string): Promise<string> =>
  (await f.admin.query('SELECT id FROM gate_event WHERE client_event_id = $1', [clientEventId]))
    .rows[0].id;
const readRow = async (id: string) =>
  (await f.admin.query('SELECT gate_event_id, text_confirmed FROM plate_read WHERE id = $1', [id]))
    .rows[0];
const views = async (id: string) =>
  (
    await f.admin.query(
      `SELECT actor_id, building_id, detail FROM audit_log WHERE action = 'photo.viewed' AND subject_id = $1`,
      [id],
    )
  ).rows;
const code = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  return (e as AppError).code;
};
/** A photo and the turned-away car it belongs to: the shortest way to an event of any plate. */
async function visit(plate = newPlate(), who = guard) {
  const { plateReadId } = await plates.read(who, jpeg);
  const e = event(plate);
  expect((await gate.turnAway(who, e)).status).toBe('accepted');
  return { plate, plateReadId, clientEventId: e.clientEventId };
}
async function linked() {
  const v = await visit();
  expect(await plates.link(guard, v.plateReadId, v.clientEventId)).toBe(true);
  return { ...v, id: await eventId(v.clientEventId) };
}

beforeAll(async () => {
  f = await setup();
  dir = await mkdtemp(join(tmpdir(), 'gatebay-photo-'));
  store = new EncryptedFileStore(dir, f.config.APP_SECRET);
  gate = new GateService(f.db);
  building = new BuildingService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  mgrB = (await signIn(f, 'mgr.b@example.com')).ctx;
  admin1 = (await signIn(f, 'admin.a1@example.com')).ctx;
  const dev = await f.auth.registerDevice(mgr, 'Photo test phone');
  guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#777' } })
    .jpeg()
    .toBuffer();
});
beforeEach(() => {
  // A new service each time: the upload limit per minute is not what is tested here.
  plates = new PlateService(f.db, store, {
    read: async () => [{ text: 'MH12AB1234', confidence: 0.91 }],
  });
});
afterAll(async () => {
  await f.close();
  await rm(dir, { recursive: true, force: true });
});

describe('linking a photo to its gate event', () => {
  it('fills the event once, for the plate the guard confirmed', async () => {
    const v = await visit();
    await plates.confirm(guard, v.plateReadId, v.plate);
    expect(await plates.link(guard, v.plateReadId, v.clientEventId)).toBe(true);
    const id = await eventId(v.clientEventId);
    expect(await readRow(v.plateReadId)).toEqual({ gate_event_id: id, text_confirmed: v.plate });
    // Not moved to a second event, and a second photo does not take the first one's place.
    const again = await visit(v.plate);
    expect(await plates.link(guard, v.plateReadId, again.clientEventId)).toBe(false);
    expect(await plates.link(guard, again.plateReadId, v.clientEventId)).toBe(false);
    expect((await readRow(v.plateReadId)).gate_event_id).toBe(id);
  });

  it('works for an entry made offline, which never reached the lookup', async () => {
    const plate = newPlate();
    const { plateReadId } = await plates.read(guard, jpeg);
    // As the guard screen sends it: the photo id travels with the event and does not disturb it.
    const e = event(plate, {
      direction: 'IN' as const,
      occurredAt: new Date().toISOString(),
      plateReadId,
    });
    const [r] = await gate.batch(guard, [e]);
    expect(r!.status).toMatch(/^accepted/);
    expect(await plates.link(guard, plateReadId, e.clientEventId)).toBe(true);
    expect((await readRow(plateReadId)).text_confirmed).toBe(plate);
  });

  it('a photo id that is nonsense changes nothing and throws nothing', async () => {
    const v = await visit();
    expect(await plates.link(guard, 'nope', v.clientEventId)).toBe(false);
    expect(await plates.link(guard, randomUUID(), v.clientEventId)).toBe(false);
    expect(await plates.link(guard, v.plateReadId, randomUUID())).toBe(false);
  });

  it('refuses another plate, another person, another building and an old photo', async () => {
    const v = await visit();
    await plates.confirm(guard, v.plateReadId, newPlate());
    expect(await plates.link(guard, v.plateReadId, v.clientEventId)).toBe(false);

    const w = await visit();
    // Someone else in the building, on no shared phone.
    expect(await plates.link(mgr, w.plateReadId, w.clientEventId)).toBe(false);
    expect(await plates.link(mgrB, w.plateReadId, w.clientEventId)).toBe(false);
    // The guard's photo with an event the manager recorded.
    const byMgr = await visit(newPlate(), mgr);
    expect(await plates.link(guard, w.plateReadId, byMgr.clientEventId)).toBe(false);
    // The same phone in another guard's hands is allowed.
    const sharedPhone = { ...mgr, deviceId: guard.deviceId };
    await f.admin.query(
      `UPDATE plate_read SET created_at = now() - interval '4 hours' WHERE id = $1`,
      [w.plateReadId],
    );
    expect(await plates.link(sharedPhone, w.plateReadId, w.clientEventId)).toBe(false);
    await f.admin.query(
      `UPDATE plate_read SET created_at = now() - interval '2 hours' WHERE id = $1`,
      [w.plateReadId],
    );
    expect(await plates.link(sharedPhone, w.plateReadId, w.clientEventId)).toBe(true);
  });

  it('the web role cannot say later that someone else took the photo', async () => {
    const v = await visit();
    await expect(
      f.db.withContext(
        { userId: guard.userId, buildingId: guard.buildingId!, role: 'guard' },
        (tx) =>
          tx.$executeRaw`UPDATE plate_read SET user_id = ${mgr.userId}::uuid WHERE id = ${v.plateReadId}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('looking at the photo', () => {
  it('the manager sees the picture and what was read and confirmed; each picture sent is audited', async () => {
    const v = await linked();
    const p = await plates.photo(mgr, v.id);
    expect(p).toMatchObject({
      eventId: v.id,
      plate: v.plate,
      textRead: 'MH12AB1234',
      textConfirmed: v.plate,
      state: 'ok',
    });
    expect(p.deleteAfter!.getTime()).toBeGreaterThan(Date.now());
    // Nothing that names the stored file leaves the server.
    expect(JSON.stringify(p)).not.toMatch(/building\/|\.bin|image_key/);
    expect(JSON.stringify(p)).not.toContain(v.plateReadId);
    expect(await views(v.id)).toHaveLength(0);

    const bytes = await plates.image(mgr, v.id);
    expect((await sharp(bytes).metadata()).format).toBe('jpeg');
    expect(await views(v.id)).toEqual([
      { actor_id: mgr.userId, building_id: ID.buildingA, detail: {} },
    ]);
    await plates.image(mgr, v.id);
    expect(await views(v.id)).toHaveLength(2);
  });

  it('nobody else sees it: guards, company admins, or the manager of another building', async () => {
    const v = await linked();
    for (const who of [guard, admin1, { ...guard, buildingId: ID.buildingB }]) {
      expect(await code(plates.photo(who, v.id))).toBe('forbidden');
      expect(await code(plates.image(who, v.id))).toBe('forbidden');
    }
    // Another building's event looks like one that does not exist.
    expect(await code(plates.photo(mgrB, v.id))).toBe('not_found');
    expect(await code(plates.image(mgrB, v.id))).toBe('not_found');
    expect(await code(plates.image(mgr, randomUUID()))).toBe('not_found');
    expect(await code(plates.image(mgr, '../../etc/passwd'))).toBe('not_found');
    expect(await views(v.id)).toHaveLength(0);
  });

  it('a deleted photo and one that cannot be opened say so, and are not counted as seen', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const v = await linked();
    const key = (
      await f.admin.query('SELECT image_key FROM plate_read WHERE id=$1', [v.plateReadId])
    ).rows[0].image_key as string;
    await writeFile(join(dir, ...key.split('/')), Buffer.alloc(200, 7));
    expect((await plates.photo(mgr, v.id)).state).toBe('unreadable');
    expect(await code(plates.image(mgr, v.id))).toBe('photo_unreadable');
    await store.delete(key);
    expect((await plates.photo(mgr, v.id)).state).toBe('unreadable');
    expect(log.mock.calls.flat().join(' ')).not.toContain(ID.buildingA); // no path in the log

    await f.admin.query('UPDATE plate_read SET image_key = NULL WHERE id = $1', [v.plateReadId]);
    expect(await plates.photo(mgr, v.id)).toMatchObject({
      state: 'deleted',
      textConfirmed: v.plate,
    });
    expect(await code(plates.image(mgr, v.id))).toBe('photo_deleted');
    expect(await views(v.id)).toHaveLength(0);
    log.mockRestore();
  });

  it('the gate log marks events that have a photo, for the manager only and until it is deleted', async () => {
    const v = await linked();
    const mark = async (who: AuthContext) =>
      (await building.log(who)).rows.find((r) => r.id === v.id)?.photo;
    expect(await mark(mgr)).toBe(true);
    expect((await building.log(admin1)).rows.some((r) => r.photo)).toBe(false);
    await f.admin.query('UPDATE plate_read SET image_key = NULL WHERE id = $1', [v.plateReadId]);
    expect(await mark(mgr)).toBe(false);
  });
});
