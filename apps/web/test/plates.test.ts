import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { EncryptedFileStore } from '@gatebay/db';
import { AppError } from '@gatebay/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PlateService } from '../src/server/plates';
import {
  HttpPlateReader,
  ReaderUnavailable,
  type PlateCandidate,
  type PlateReader,
} from '../src/server/reader';
import { prepareImage } from '../src/server/reader/image';
import { ID, setup, signIn, type Fixture } from './helpers';
import type { AuthContext } from '../src/server/auth/types';

let f: Fixture;
let dir: string;
let guard: AuthContext;
let ca: AuthContext;
let answer: () => Promise<PlateCandidate[]> = async () => [];
const reader: PlateReader = { read: () => answer() };
let plates: PlateService;

const photo = (w = 640, h = 480) =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } })
    .jpeg()
    .toBuffer();

const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
};

beforeAll(async () => {
  f = await setup();
  dir = await mkdtemp(join(tmpdir(), 'gatebay-plates-'));
  plates = new PlateService(f.db, new EncryptedFileStore(dir, f.config.APP_SECRET), reader);
  const mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  const dev = await f.auth.registerDevice(mgr, 'Plate test phone');
  guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  ca = (await signIn(f, 'admin.a1@example.com')).ctx;
});
afterAll(async () => {
  await f.close();
  await rm(dir, { recursive: true, force: true });
});

describe('reading a photo', () => {
  it('stores the picture encrypted with a delete date, and returns the reader suggestion', async () => {
    answer = async () => [{ text: 'MH12AB1234', confidence: 0.87 }];
    const r = await plates.read(guard, await photo());
    expect(r.status).toBe('ok');
    expect(r.candidates[0]!.text).toBe('MH12AB1234');
    const row = (
      await f.admin.query(
        `SELECT p.image_key, p.text_read, p.confidence, p.text_confirmed,
                (p.delete_after - now()) AS left, b.photo_retention_days AS days
           FROM plate_read p JOIN building b ON b.id = p.building_id WHERE p.id=$1`,
        [r.plateReadId],
      )
    ).rows[0];
    expect(row.text_read).toBe('MH12AB1234');
    expect(row.text_confirmed).toBeNull();
    expect(row.image_key).toMatch(new RegExp(`^building/${ID.buildingA}/`));
    expect(row.left.days).toBeGreaterThanOrEqual(row.days - 1);
    const onDisk = await readFile(join(dir, ...(row.image_key as string).split('/')));
    expect(onDisk.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false); // not a bare JPEG
  });

  it('a reader that is down, slow or broken is a normal answer, never an error', async () => {
    let w = 660; // a different picture each time: in a sandbox the reader's answer for one picture is remembered
    for (const why of ['down', 'timeout', 'bad_answer', 'not_configured'] as const) {
      answer = async () => {
        throw new ReaderUnavailable(why);
      };
      const r = await plates.read(guard, await photo(w++, 480));
      expect(r.status).toBe('unavailable');
      expect(r.candidates).toEqual([]);
    }
  });

  it('a photo with no plate in it says so', async () => {
    answer = async () => [];
    expect((await plates.read(guard, await photo(670, 480))).status).toBe('none');
  });

  it('a bug in the reader is still a bug, not a quiet "unavailable"', async () => {
    answer = async () => {
      throw new TypeError('boom');
    };
    await expect(plates.read(guard, await photo(671, 480))).rejects.toThrow('boom');
  });

  it('only a guard or the manager can read plates', async () => {
    await rejects(plates.read(ca, await photo()), 'forbidden');
  });

  it('what the guard confirms is recorded next to what the reader said, once', async () => {
    answer = async () => [{ text: 'MH12AB1234', confidence: 0.6 }];
    const r = await plates.read(guard, await photo());
    await plates.confirm(guard, r.plateReadId, 'mh 12 ab 1239');
    await plates.confirm(guard, r.plateReadId, 'MH12AB0000'); // a second confirm changes nothing
    const row = (
      await f.admin.query('SELECT text_read, text_confirmed FROM plate_read WHERE id=$1', [
        r.plateReadId,
      ])
    ).rows[0];
    expect(row).toEqual({ text_read: 'MH12AB1234', text_confirmed: 'MH12AB1239' });
    await rejects(plates.confirm(guard, 'nope', 'MH12AB1239'), 'invalid_plate_read');
    await rejects(plates.confirm(guard, r.plateReadId, '!!'), 'plate_invalid_characters');
  });
});

describe('limits and isolation', () => {
  it('too many photos in a minute from one guard are refused', async () => {
    answer = async () => [];
    const own = new PlateService(
      f.freshDb(),
      new EncryptedFileStore(dir, f.config.APP_SECRET),
      reader,
    );
    const img = await photo(64, 64);
    for (let i = 0; i < 20; i++) await own.read(guard, img);
    await rejects(own.read(guard, img), 'rate_limited');
  });

  it("another building's manager cannot confirm a read it cannot see", async () => {
    answer = async () => [{ text: 'MH12AB1234', confidence: 0.6 }];
    const r = await plates.read(guard, await photo());
    const other = (await signIn(f, 'mgr.b@example.com')).ctx;
    await plates.confirm(other, r.plateReadId, 'MH12AB9999');
    const row = (
      await f.admin.query('SELECT text_confirmed FROM plate_read WHERE id=$1', [r.plateReadId])
    ).rows[0];
    expect(row.text_confirmed).toBeNull();
  });
});

describe('image checks', () => {
  it('refuses a file by its content, not its name or declared type', async () => {
    await rejects(prepareImage(Buffer.from('<html>not a picture</html>')), 'invalid_image_type');
    await rejects(prepareImage(Buffer.from('%PDF-1.7 ...')), 'invalid_image_type');
    await rejects(prepareImage(Buffer.alloc(0)), 'image_empty');
  });

  it('refuses a file over 3 MB, and a small file that unpacks to more than 4 megapixels', async () => {
    await rejects(
      prepareImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3 * 1024 * 1024)])),
      'image_too_large',
    );
    const bomb = await sharp({
      create: { width: 3000, height: 3000, channels: 3, background: '#fff' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(3 * 1024 * 1024);
    await rejects(prepareImage(bomb), 'image_too_large');
  });

  it('a corrupt picture with a valid start is a clean error', async () => {
    const good = await photo();
    const corrupt = Buffer.concat([good.subarray(0, 200), Buffer.alloc(400, 7)]);
    await rejects(prepareImage(corrupt), 'image_unreadable');
  });

  it('writes a new JPEG without location or camera data, and turns it upright', async () => {
    const withMeta = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#444' },
    })
      .withExif({ IFD0: { Copyright: 'someone', Make: 'PhoneCo' } })
      .jpeg()
      .toBuffer();
    expect((await sharp(withMeta).metadata()).exif).toBeDefined();
    const out = await prepareImage(withMeta);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
    expect(out.includes(Buffer.from('PhoneCo'))).toBe(false);
  });

  it('shrinks a big photo to 1600 px on the long side', async () => {
    const out = await prepareImage(await photo(2400, 1200));
    expect((await sharp(out).metadata()).width).toBe(1600);
  });

  it('nothing is stored for a refused upload', async () => {
    const before = (await readdir(dir, { recursive: true })).length;
    await rejects(plates.read(guard, Buffer.from('nope')), 'invalid_image_type');
    expect((await readdir(dir, { recursive: true })).length).toBe(before);
  });
});

describe('the reader client', () => {
  const ok =
    (b: unknown, status = 200) =>
    async () =>
      Response.json(b, { status });
  const img = Buffer.from([0xff, 0xd8, 0xff]);

  it('returns candidates and drops malformed ones', async () => {
    const r = new HttpPlateReader(
      'http://r',
      500,
      ok({
        candidates: [
          { text: 'MH12AB1234', confidence: 0.9 },
          { text: 'bad text!', confidence: 0.9 },
          { text: 'KA01AB1234', confidence: 7 },
          { text: 'KA01AB1235' },
        ],
      }) as typeof fetch,
    );
    expect(await r.read(img)).toEqual([
      { text: 'MH12AB1234', confidence: 0.9 },
      { text: 'KA01AB1234', confidence: 1 },
    ]);
  });

  it('sends the shared secret when there is one, and a refusal is said in the log without the secret', async () => {
    const seen: (string | null)[] = [];
    const spy = (status: number) =>
      (async (_u: string, init: RequestInit) => {
        seen.push(new Headers(init.headers).get('x-reader-secret'));
        return Response.json({ candidates: [] }, { status });
      }) as unknown as typeof fetch;
    await new HttpPlateReader('http://r', 500, spy(200), 'shared-secret').read(img);
    await new HttpPlateReader('http://r', 500, spy(200)).read(img);
    expect(seen).toEqual(['shared-secret', null]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      new HttpPlateReader('http://r', 500, spy(401), 'shared-secret').read(img),
    ).rejects.toMatchObject({ why: 'down' });
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0])).toContain('READER_SECRET');
    expect(String(log.mock.calls[0])).not.toContain('shared-secret');
    log.mockRestore();
  });

  it('maps a dead service, a timeout and a bad answer to ReaderUnavailable', async () => {
    const down = new HttpPlateReader('http://r', 500, (async () => {
      throw new TypeError('connect ECONNREFUSED');
    }) as typeof fetch);
    await expect(down.read(img)).rejects.toMatchObject({ why: 'down' });
    const slow = new HttpPlateReader('http://r', 500, (async () => {
      throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    }) as typeof fetch);
    await expect(slow.read(img)).rejects.toMatchObject({ why: 'timeout' });
    await expect(
      new HttpPlateReader('http://r', 500, ok({ error: 'x' }, 500) as typeof fetch).read(img),
    ).rejects.toMatchObject({ why: 'down' });
    await expect(
      new HttpPlateReader('http://r', 500, ok({ error: 'x' }, 422) as typeof fetch).read(img),
    ).rejects.toMatchObject({ why: 'bad_answer' });
    await expect(
      new HttpPlateReader('http://r', 500, ok({ nope: 1 }) as typeof fetch).read(img),
    ).rejects.toMatchObject({ why: 'bad_answer' });
  });
});

describe('limits on the reader (known issue 39)', () => {
  it('in a sandbox the same sample photo is stored once and the reader is asked once', async () => {
    const sandboxGuard = { ...guard, sandbox: true } as AuthContext;
    let calls = 0;
    answer = async () => {
      calls++;
      return [{ text: 'MH12AB1234', confidence: 0.9 }];
    };
    const img = await photo(641, 481);
    const before = (await readdir(join(dir, 'building', ID.buildingA)).catch(() => [])).length;
    const a = await plates.read(sandboxGuard, img);
    const b = await plates.read(sandboxGuard, img);
    const c = await plates.read(sandboxGuard, img);
    expect([a.status, b.status, c.status]).toEqual(['ok', 'ok', 'ok']);
    expect(calls).toBe(1);
    const after = (await readdir(join(dir, 'building', ID.buildingA))).length;
    expect(after - before).toBe(1);
    // three reads are still three records, each confirmed on its own
    expect(new Set([a.plateReadId, b.plateReadId, c.plateReadId]).size).toBe(3);
  });

  it('at most two photos are read at once; the rest are told to type the plate', async () => {
    const limited = new PlateService(
      f.db,
      new EncryptedFileStore(dir, f.config.APP_SECRET),
      reader,
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    answer = async () => {
      await gate;
      return [{ text: 'MH12AB1234', confidence: 0.9 }];
    };
    const imgs = await Promise.all([photo(650, 480), photo(651, 480), photo(652, 480)]);
    const pending = imgs.map((i) => limited.read(guard, i));
    await new Promise((r) => setTimeout(r, 400));
    release();
    const out = (await Promise.all(pending)).map((r) => r.status).sort();
    expect(out).toEqual(['ok', 'ok', 'unavailable']);
  });
});
