import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** Private object storage for plate photos (PRD FR-28). One implementation here: encrypted files on local disk. */
export interface ImageStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Deleting a key that is not there is not an error; the answer says whether there was a file. */
  delete(key: string): Promise<boolean>;
}

// building/<building uuid>/<image uuid>.bin  (sandbox buildings: sandbox/<sandbox uuid>/...)
const KEY = /^(building|sandbox)\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/;
const IV = 12;
const TAG = 16;

export const imageKey = (buildingId: string, imageId: string): string =>
  `building/${buildingId}/${imageId}.bin`;

/**
 * AES-256-GCM per file. The key is derived from the application secret, the key name is bound in as additional
 * data (a file copied under another name will not open), and the file holds iv | tag | ciphertext. Object names
 * are checked against a strict pattern, so a key can never point outside the storage folder.
 */
export class EncryptedFileStore implements ImageStore {
  private readonly key: Buffer;
  private readonly dir: string;
  /**
   * A relative folder is taken from where `npm run` was started (INIT_CWD), not from the process's own folder: the
   * web app runs from apps/web and the worker from the repository root, and they must open the same folder.
   */
  constructor(dir: string, secret: string) {
    this.dir = resolve(process.env.INIT_CWD ?? process.cwd(), dir);
    this.key = Buffer.from(hkdfSync('sha256', secret, 'gatebay', 'image-store-v1', 32));
  }

  private path(key: string): string {
    if (!KEY.test(key)) throw new Error('bad_image_key');
    return join(this.dir, ...key.split('/'));
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const iv = randomBytes(IV);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(key));
    const body = Buffer.concat([c.update(bytes), c.final()]);
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    // Written under a temporary name and renamed, so a crash never leaves a half-written file under a live key.
    const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 });
    await rename(tmp, p);
  }

  async get(key: string): Promise<Buffer> {
    const raw = await readFile(this.path(key));
    if (raw.length < IV + TAG) throw new Error('image_file_truncated');
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, IV), {
      authTagLength: TAG,
    });
    d.setAAD(Buffer.from(key));
    d.setAuthTag(raw.subarray(IV, IV + TAG));
    return Buffer.concat([d.update(raw.subarray(IV + TAG)), d.final()]);
  }

  async delete(key: string): Promise<boolean> {
    const p = this.path(key);
    const existed = await stat(p).then(
      () => true,
      () => false,
    );
    await rm(p, { force: true });
    return existed;
  }
}
