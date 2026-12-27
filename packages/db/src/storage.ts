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
// The start of every file written since the key id was added: a mark with the version in its last byte, then the key id.
// Older files start with their random iv; the chance of one looking like the mark is one in a million million.
const MARK = Buffer.from('GBIM\x01', 'latin1');
const KEY_ID = 8;
const HEADER = MARK.length + KEY_ID;

const derive = (secret: string, info: string, bytes: number): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, 'gatebay', info, bytes));

export const imageKey = (buildingId: string, imageId: string): string =>
  `building/${buildingId}/${imageId}.bin`;

function open(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (sealed.length < IV + TAG) throw new Error('image_file_truncated');
  const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV), { authTagLength: TAG });
  d.setAAD(aad);
  d.setAuthTag(sealed.subarray(IV, IV + TAG));
  return Buffer.concat([d.update(sealed.subarray(IV + TAG)), d.final()]);
}

/**
 * AES-256-GCM per file. The key is derived from the application secret, and the file holds
 * mark | key id | iv | tag | ciphertext. The key id says which secret wrote it, so photos stay readable after
 * APP_SECRET changes as long as the old one is given as a previous secret. The header and the key name are bound in as
 * additional data: a file whose header was changed, or that was copied under another name, will not open. Files from
 * before the header hold iv | tag | ciphertext and are still read. Object names are checked against a strict pattern,
 * so a key can never point outside the storage folder.
 */
export class EncryptedFileStore implements ImageStore {
  /** The first one writes; all of them read. */
  private readonly keys: { id: Buffer; key: Buffer }[];
  private readonly dir: string;
  /**
   * A relative folder is taken from where `npm run` was started (INIT_CWD), not from the process's own folder: the
   * web app runs from apps/web and the worker from the repository root, and they must open the same folder.
   */
  constructor(dir: string, secret: string, previousSecrets: readonly string[] = []) {
    this.dir = resolve(process.env.INIT_CWD ?? process.cwd(), dir);
    this.keys = [secret, ...previousSecrets].map((s) => ({
      id: derive(s, 'image-store-key-id-v1', KEY_ID),
      key: derive(s, 'image-store-v1', 32),
    }));
  }

  private path(key: string): string {
    if (!KEY.test(key)) throw new Error('bad_image_key');
    return join(this.dir, ...key.split('/'));
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const { id, key: secretKey } = this.keys[0]!;
    const header = Buffer.concat([MARK, id]);
    const iv = randomBytes(IV);
    const c = createCipheriv('aes-256-gcm', secretKey, iv);
    c.setAAD(Buffer.concat([header, Buffer.from(key)]));
    const body = Buffer.concat([c.update(bytes), c.final()]);
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    // Written under a temporary name and renamed, so a crash never leaves a half-written file under a live key.
    const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, Buffer.concat([header, iv, c.getAuthTag(), body]), { mode: 0o600 });
    await rename(tmp, p);
  }

  async get(key: string): Promise<Buffer> {
    const raw = await readFile(this.path(key));
    if (raw.length >= HEADER && raw.subarray(0, MARK.length).equals(MARK)) {
      const header = raw.subarray(0, HEADER);
      const k = this.keys.find((x) => x.id.equals(header.subarray(MARK.length)));
      if (!k) throw new Error('image_key_unknown');
      return open(k.key, raw.subarray(HEADER), Buffer.concat([header, Buffer.from(key)]));
    }
    // An old file does not say which secret wrote it, so each one is tried.
    let failed: unknown;
    for (const k of this.keys)
      try {
        return open(k.key, raw, Buffer.from(key));
      } catch (e) {
        failed = e;
      }
    throw failed;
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
