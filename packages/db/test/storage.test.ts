import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EncryptedFileStore, createDb, imageKey, retentionImages } from '../src/index';
import { env } from './helpers';
import { ID, buildWorld, wipeWorld } from './world';

const SECRET = 'test-secret-0123456789abcdef0123456789';
const admin = new pg.Pool({ connectionString: env('DATABASE_URL_ADMIN'), max: 3 });
const db = createDb(env('DATABASE_URL_WORKER'), { poolMax: 3 });
let dir: string;
let store: EncryptedFileStore;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gatebay-img-'));
  store = new EncryptedFileStore(dir, SECRET);
  await buildWorld(admin);
});
afterAll(async () => {
  await wipeWorld(admin);
  await admin.end();
  await db.disconnect();
  await rm(dir, { recursive: true, force: true });
});

const newKey = () => imageKey(ID.buildingA, randomUUID());

describe('encrypted file store', () => {
  it('round-trips, and the file on disk does not contain the picture', async () => {
    const k = newKey();
    const bytes = Buffer.from('JPEG-LOOKING-PLAINTEXT-'.repeat(20));
    await store.put(k, bytes);
    expect((await store.get(k)).equals(bytes)).toBe(true);
    const raw = await readFile(join(dir, ...k.split('/')));
    expect(raw.includes(Buffer.from('JPEG-LOOKING'))).toBe(false);
  });

  it('refuses a file that was changed, moved to another name, or read with another secret', async () => {
    const k = newKey();
    await store.put(k, Buffer.from('secret picture'));
    const path = join(dir, ...k.split('/'));
    const raw = await readFile(path);
    // Changed
    const bad = Buffer.from(raw);
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    await writeFile(path, bad);
    await expect(store.get(k)).rejects.toThrow();
    await writeFile(path, raw);
    // Another secret
    await expect(new EncryptedFileStore(dir, SECRET + 'x').get(k)).rejects.toThrow();
    // Moved to another name in the same folder
    const k2 = newKey();
    await store.put(k2, Buffer.from('other'));
    await rename(path, join(dir, ...k2.split('/')));
    await expect(store.get(k2)).rejects.toThrow();
  });

  it('only accepts well-formed object names, so a key cannot leave the folder', async () => {
    for (const k of [
      '../x',
      'building/../../etc/passwd',
      'building/a/b.bin',
      '/abs',
      `building/${ID.buildingA}/x.bin`,
    ])
      await expect(store.put(k, Buffer.from('x'))).rejects.toThrow('bad_image_key');
  });

  it('deleting says whether there was a file, and a missing one is not an error', async () => {
    const k = newKey();
    await store.put(k, Buffer.from('x'));
    expect(await store.delete(k)).toBe(true);
    expect(await store.delete(k)).toBe(false);
  });

  it('refuses a file that is too short to hold its header', async () => {
    const k = newKey();
    await store.put(k, Buffer.from('x'));
    await writeFile(join(dir, ...k.split('/')), Buffer.alloc(10));
    await expect(store.get(k)).rejects.toThrow('image_file_truncated');
  });

  it('a relative folder means the same place for every process started from one npm run', async () => {
    const before = process.env.INIT_CWD;
    process.env.INIT_CWD = dir;
    try {
      const rel = new EncryptedFileStore('rel-images', SECRET);
      const k = newKey();
      await rel.put(k, Buffer.from('where am i'));
      expect((await readFile(join(dir, 'rel-images', ...k.split('/')))).length).toBeGreaterThan(0);
    } finally {
      if (before === undefined) delete process.env.INIT_CWD;
      else process.env.INIT_CWD = before;
    }
  });
});

describe('photo retention job', () => {
  async function plateRead(deleteAfter: string, withObject: boolean) {
    const id = randomUUID();
    const k = imageKey(ID.buildingA, id);
    if (withObject) await store.put(k, Buffer.from('photo'));
    await admin.query(
      `INSERT INTO plate_read (id, building_id, image_key, text_read, text_confirmed, delete_after)
       VALUES ($1,$2,$3,'MH12AB1234','MH12AB1234', now() + $4::interval)`,
      [id, ID.buildingA, k, deleteAfter],
    );
    return { id, k };
  }

  it('deletes the object, then clears the key, and keeps the row and its text', async () => {
    const due = await plateRead('-1 hour', true);
    const later = await plateRead('2 days', true);
    const noObject = await plateRead('-1 minute', false);
    const r = await retentionImages(db, store);
    expect(r.failed).toBe(0);
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    expect(r.missing).toBeGreaterThanOrEqual(1); // the row with no file on disk is reported, then cleared

    const rows = await admin.query(
      'SELECT id, image_key, text_confirmed FROM plate_read WHERE id = ANY($1)',
      [[due.id, later.id, noObject.id]],
    );
    const by = Object.fromEntries(rows.rows.map((x) => [x.id, x]));
    expect(by[due.id].image_key).toBeNull();
    expect(by[due.id].text_confirmed).toBe('MH12AB1234');
    expect(by[noObject.id].image_key).toBeNull();
    expect(by[later.id].image_key).toBe(later.k);
    await expect(store.get(due.k)).rejects.toThrow();
    expect((await store.get(later.k)).toString()).toBe('photo');
  });

  it('a row that cannot be deleted does not stop the others, and is reported', async () => {
    const bad = randomUUID();
    await admin.query(
      `INSERT INTO plate_read (id, building_id, image_key, delete_after) VALUES ($1,$2,'not-a-valid-key', now() - interval '10 days')`,
      [bad, ID.buildingA],
    );
    const good = await plateRead('-1 hour', true);
    const r = await retentionImages(db, store);
    expect(r.failed).toBe(1);
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    const rows = await admin.query('SELECT id, image_key FROM plate_read WHERE id = ANY($1)', [
      [bad, good.id],
    ]);
    const by = Object.fromEntries(rows.rows.map((x) => [x.id, x.image_key]));
    expect(by[good.id]).toBeNull();
    expect(by[bad]).toBe('not-a-valid-key');
    await admin.query('DELETE FROM plate_read WHERE id=$1', [bad]);
  });

  it('the web role can annotate a read but cannot delete one or move its delete date', async () => {
    const app = new pg.Pool({ connectionString: env('DATABASE_URL_APP'), max: 1 });
    try {
      const c = await app.connect();
      await expect(c.query('DELETE FROM plate_read')).rejects.toThrow(/permission denied/);
      await expect(
        c.query(`UPDATE plate_read SET delete_after = now() + interval '1 year'`),
      ).rejects.toThrow(/permission denied/);
      await expect(c.query(`UPDATE plate_read SET image_key = NULL`)).rejects.toThrow(
        /permission denied/,
      );
      c.release();
    } finally {
      await app.end();
    }
  });
});
