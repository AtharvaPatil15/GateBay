import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import type { Db, DemoCaps, OutboxRow } from '@gatebay/db';
import { AppError, forbidden, hashToken, hmac, safeEqual } from '@gatebay/shared';
import { addDemoStory, generateTestWorld, type DemoStory, type TestWorld } from '@gatebay/seed';
import type { AuthService } from './auth/service';
import type { Config } from './config';
import { codeFor, tokenFor } from './passes';
import { RequestService } from './requests';
import samples from '../../public/demo-plates/labels.json';

/** The wording a sandbox may put on a request, so the demo domain cannot carry text an attacker wrote (DEMO-9). */
export const DEMO_PURPOSES = [
  'Meeting',
  'Delivery',
  'Interview',
  'Maintenance visit',
  'Client visit',
] as const;

export const POW_BITS = 16;
const POW_TTL_MS = 10 * 60_000;
const SAMPLE_PLATES = 4; // the first four sample photos belong to registered cars; the rest are unknown cars

/** The part of an address that stands for one client: the IPv4 address, or the first 64 bits of an IPv6 one. */
export function networkOf(ip: string): string | null {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(ip); // includes IPv4-mapped IPv6
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.every((n) => n <= 255) ? parts.join('.') : null;
  }
  if (!isIPv6(ip)) return null;
  const [head = '', tail] = ip.split('::') as [string, string | undefined];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(Math.max(missing, 0)).fill('0'), ...right];
  if (groups.length !== 8) return null;
  return groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().padStart(4, '0'))
    .join(':');
}

function bitsOk(hash: Buffer, bits: number): boolean {
  let left = bits;
  for (const byte of hash) {
    if (left <= 0) return true;
    if (left >= 8) {
      if (byte !== 0) return false;
      left -= 8;
    } else return byte >> (8 - left) === 0;
  }
  return left <= 0;
}

/** The part of a sandbox's life the visitor sees: a private building seeded with invented data. */
export class DemoService {
  private readonly used = new Map<string, number>();
  constructor(
    private readonly db: Db,
    private readonly auth: AuthService,
    private readonly cfg: Config,
  ) {}

  get enabled(): boolean {
    return this.cfg.DEMO_MODE === 'true';
  }
  caps(): DemoCaps {
    return {
      globalCap: this.cfg.DEMO_MAX_SANDBOXES,
      reserve: this.cfg.DEMO_RESERVED,
      perBucket: this.cfg.DEMO_PER_BUCKET,
      perBucketHour: this.cfg.DEMO_PER_BUCKET_HOUR,
      idleHours: 2, // a sandbox nobody touches goes after 2 hours; use stretches it to 24 (demo_target)
      totalHours: 72,
    };
  }

  // ------------------------------------------------------------ the entry check (a speed bump, not a lock)

  /** A signed challenge the browser must spend a moment on before a sandbox is made. */
  challenge(): { challenge: string; bits: number } {
    const exp = Date.now() + POW_TTL_MS;
    const rand = randomBytes(12).toString('base64url');
    const sig = hmac(this.cfg.APP_SECRET, `demo-pow:${exp}.${rand}`);
    return { challenge: `${exp}.${rand}.${sig}`, bits: POW_BITS };
  }
  private verifyWork(challenge: string, nonce: string): void {
    const parts = challenge.split('.');
    const [exp, rand, sig] = parts;
    const now = Date.now();
    if (parts.length !== 3 || !exp || !rand || !sig || !/^\d{1,16}$/.test(exp) || nonce.length > 40)
      throw new AppError('demo_check_failed', 400);
    if (!safeEqual(sig, hmac(this.cfg.APP_SECRET, `demo-pow:${exp}.${rand}`)) || Number(exp) < now)
      throw new AppError('demo_check_failed', 400);
    if (this.used.has(challenge)) throw new AppError('demo_check_failed', 400);
    const h = createHash('sha256').update(`${challenge}:${nonce}`).digest();
    if (!bitsOk(h, POW_BITS)) throw new AppError('demo_check_failed', 400);
    for (const [k, v] of this.used) if (v < now) this.used.delete(k);
    this.used.set(challenge, Number(exp));
  }

  // ------------------------------------------------------------ owner invitations (the reserved pool)

  /** An invitation link token: expiry, random part, signature. Made by `npm run demo:invite`, never by the web. */
  static makeInvite(secret: string, days: number): string {
    const exp = Date.now() + days * 86_400_000;
    const rand = randomBytes(9).toString('base64url');
    return `${exp}.${rand}.${hmac(secret, `demo-invite:${exp}.${rand}`)}`;
  }
  /** Uses per invitation, counted in the database: a leaked link cannot drain the whole reserve (known issue 48). */
  private static readonly INVITE_USES = 5;
  private inviteOk(token: string | undefined): boolean {
    if (!token) return false;
    const parts = token.split('.');
    const [exp, rand, sig] = parts;
    if (parts.length !== 3 || !exp || !rand || !sig || !/^\d{1,16}$/.test(exp)) return false;
    return (
      Number(exp) > Date.now() &&
      safeEqual(sig, hmac(this.cfg.APP_SECRET, `demo-invite:${exp}.${rand}`))
    );
  }

  // ------------------------------------------------------------ making a sandbox

  /**
   * IPv4 as is, IPv6 reduced to its /64 (the first four groups of the fully written address), then hashed.
   * Undefined or unparseable when no trustworthy address exists.
   */
  bucketOf(ip: string | undefined): string | null {
    if (!ip) return null;
    const grouped = networkOf(ip.trim());
    return grouped ? hmac(this.cfg.APP_SECRET, `demo-bucket:${grouped}`).slice(0, 24) : null;
  }

  isPaused(): Promise<boolean> {
    return this.db.demo.isPaused();
  }

  /** Creates a sandbox and signs the visitor in as the guard. */
  async start(input: {
    challenge?: string;
    nonce?: string;
    invite?: string | undefined;
    ip: string | undefined;
  }): Promise<{ token: string; expiresAt: Date; role: string }> {
    if (!this.enabled) throw new AppError('not_found', 404);
    if (await this.db.demo.isPaused())
      throw new AppError('demo_paused', 503, 'The demo is paused for now. Try again later.');
    const invited = this.inviteOk(input.invite);
    if (invited) {
      const ok = await this.db.demo.useInvite(
        createHash('sha256').update(input.invite!).digest('hex'),
        DemoService.INVITE_USES,
      );
      if (!ok) throw new AppError('invite_used_up', 403);
    }
    if (!invited) this.verifyWork(input.challenge ?? '', input.nonce ?? '');
    const bucket = this.bucketOf(input.ip);
    const caps = this.caps();
    // Without a trustworthy address no per-client limit is possible; the global cap is then the backstop.
    const useCaps = bucket
      ? caps
      : { ...caps, perBucket: caps.globalCap, perBucketHour: caps.globalCap };
    const deviceKey = randomBytes(18).toString('base64url');
    const world = this.buildWorld(randomInt(1, 2 ** 31 - 1));
    const r = await this.db.demo.createSandbox(
      bucket ?? 'untrusted',
      { ...world, deviceKeyHmac: this.auth.deviceKeyHash(deviceKey) },
      invited,
      useCaps,
    );
    if (r.outcome === 'global_cap')
      throw new AppError('demo_full', 503, 'The demo is full right now. Try again later.');
    if (r.outcome === 'bucket_cap')
      throw new AppError(
        'demo_limit',
        429,
        'You already have the most demos this address may have.',
      );
    const guard = world.users.find((u) => u.role === 'guard');
    if (!guard) throw new AppError('demo_failed', 500);
    // The guard session needs the sandbox's tablet; ask for it the same way a role switch does.
    const dev = await this.db.anonymous.authLookupUser(guard.email);
    if (!dev?.isSandbox) throw forbidden('forbidden');
    const target = await this.deviceFor(world.building.id);
    // The car that waits for an answer is asked for by this guard, like any other, so the visitor finds its messages.
    await new RequestService(this.db, this.cfg.APP_URL).create(
      {
        userId: guard.id,
        buildingId: world.building.id,
        companyId: null,
        deviceId: target,
        role: 'guard',
      },
      world.story.waiting,
    );
    return this.auth.startDemoSession(guard.email, target, world.building.id);
  }

  private async deviceFor(buildingId: string): Promise<string> {
    const id = await this.db.demo.deviceOf(buildingId);
    if (!id) throw new AppError('demo_failed', 500);
    return id;
  }

  /**
   * The sandbox data: the generated world with the sample photo plates registered, two days of activity, and fresh
   * ids and addresses.
   */
  buildWorld(seed: number): TestWorld & { story: DemoStory } {
    const world = generateTestWorld(seed, {
      companies: 5,
      vehicles: 40,
      today: new Date().toISOString().slice(0, 10),
    });
    const taken = new Set(world.vehicles.map((v) => v.plate));
    const labels = samples as { file: string; text: string }[];
    labels.slice(0, SAMPLE_PLATES).forEach((l, i) => {
      const v = world.vehicles[i + 2]; // cars of the first company, which has room to spare
      if (!v || taken.has(l.text)) return;
      taken.delete(v.plate);
      taken.add(l.text);
      v.plate = l.text;
      v.active = true;
      v.validUntil = null;
    });
    // The sample plates stay outside: the tour tells the visitor to let them in.
    const story = addDemoStory(
      world,
      seed,
      labels.map((l) => l.text),
    );
    const tag = randomBytes(4).toString('hex');
    const ids = new Map<string, string>();
    const json = JSON.stringify({ ...world, story })
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => {
        if (!ids.has(m)) ids.set(m, randomUUID());
        return ids.get(m)!;
      })
      .replace(/@example\.com/g, `.${tag}@example.com`);
    const fresh = JSON.parse(json) as TestWorld & { story: DemoStory };
    // Working links and codes: worked out from the pass id, the way passes.ts does for a pass made by hand.
    const secret = this.cfg.APP_SECRET;
    for (const p of fresh.story.passes) {
      const token = tokenFor(secret, p.id);
      Object.assign(p, {
        tokenHash: hashToken(token),
        codeHmac: hmac(secret, `pass:${fresh.building.id}:${codeFor(secret, token)}`),
      });
    }
    return fresh;
  }

  // ------------------------------------------------------------ in the sandbox

  private sampleHashes: Set<string> | null = null;
  /**
   * In a sandbox only the twelve built-in photos may be read (doc 06 section 5), so nobody can use the demo to
   * store pictures of their own. A photo is a sample when its bytes are exactly one of the committed files.
   */
  isSample(bytes: Buffer): boolean {
    if (!this.sampleHashes) {
      const dir = [
        join(process.cwd(), 'public', 'demo-plates'),
        join(process.cwd(), 'apps', 'web', 'public', 'demo-plates'),
      ].find((d) => existsSync(d));
      const set = new Set<string>();
      if (dir)
        for (const l of samples as { file: string }[])
          set.add(
            createHash('sha256')
              .update(readFileSync(join(dir, l.file)))
              .digest('hex'),
          );
      if (set.size > 0) this.sampleHashes = set; // never remember an empty set (folder not found)
      return set.has(createHash('sha256').update(bytes).digest('hex'));
    }
    return this.sampleHashes!.has(createHash('sha256').update(bytes).digest('hex'));
  }

  async outbox(sessionId: string): Promise<OutboxRow[]> {
    return this.db.demo.outbox(sessionId, 50);
  }
  /** What the guard screen offers in place of a camera: the twelve synthetic photos and what each is. */
  samplePhotos(): { file: string; known: boolean }[] {
    return (samples as { file: string }[]).map((s, i) => ({
      file: s.file,
      known: i < SAMPLE_PLATES,
    }));
  }
}
