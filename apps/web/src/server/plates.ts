import { imageKey, type Db, type ImageStore } from '@gatebay/db';
import { AppError, forbidden, invalid, normalisePlate } from '@gatebay/shared';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';
import { MemoryThrottle } from './throttle';
import { prepareImage } from './reader/image';
import { ReaderUnavailable, type PlateCandidate, type PlateReader } from './reader';

const uuid = z.string().uuid();

export type ReadResult =
  | { status: 'ok'; plateReadId: string; candidates: PlateCandidate[] }
  /** The reader answered and saw no plate. */
  | { status: 'none'; plateReadId: string; candidates: [] }
  /** The reader is not running, too slow, or failed: the guard types the plate. Never an error. */
  | { status: 'unavailable'; plateReadId: string; candidates: [] };

/**
 * Plate from a photo (PRD FR-26 to FR-28). The photo is validated and re-encoded, stored encrypted with a delete
 * date, and shown to the reader; the reader's text is only a suggestion. What the guard confirms is recorded
 * separately, and only the confirmed text is ever sent to the gate lookup.
 */
export class PlateService {
  // Each photo costs a decode, a file write and a reader run: 20 a minute per user, 120 a minute per building.
  private readonly perUser = new MemoryThrottle(20, 60_000);
  private readonly perBuilding = new MemoryThrottle(120, 60_000);
  /** Reader calls in flight at once: the reader has no queue of its own, so extra photos wait for the guard to type. */
  private static readonly MAX_IN_FLIGHT = 2;
  private inFlight = 0;
  /** What the reader said about each demo sample photo (only the twelve samples exist), so a repeat costs nothing. */
  private readonly sampleAnswers = new Map<string, PlateCandidate[]>();

  constructor(
    private readonly db: Db,
    private readonly store: ImageStore,
    private readonly reader: PlateReader,
  ) {}

  async read(auth: AuthContext, upload: Buffer): Promise<ReadResult> {
    if (!auth.buildingId || (auth.role !== 'guard' && auth.role !== 'building_manager'))
      throw forbidden();
    const uk = `u:${auth.userId}`;
    const bk = `b:${auth.buildingId}`;
    if (this.perUser.blocked(uk) || this.perBuilding.blocked(bk))
      throw new AppError('rate_limited', 429);
    this.perUser.fail(uk);
    this.perBuilding.fail(bk);
    const image = await prepareImage(upload);
    const id = randomUUID();
    // In a demo sandbox only the twelve sample photos are accepted, so the stored file is named after the photo's own
    // hash: a sandbox holds at most twelve files however often the guard presses the button.
    const sampleHash = auth.sandbox ? createHash('sha256').update(upload).digest('hex') : null;
    const key = imageKey(
      auth.buildingId,
      sampleHash
        ? `${sampleHash.slice(0, 8)}-${sampleHash.slice(8, 12)}-4${sampleHash.slice(13, 16)}-8${sampleHash.slice(17, 20)}-${sampleHash.slice(20, 32)}`
        : id,
    );
    await this.db.withContext(toTenant(auth), async (tx) => {
      const b = await tx.building.findFirstOrThrow({ select: { photo_retention_days: true } });
      await tx.$executeRaw`INSERT INTO plate_read (id, building_id, image_key, delete_after)
        VALUES (${id}::uuid, ${auth.buildingId}::uuid, ${key},
                now() + make_interval(days => ${b.photo_retention_days}::int))`;
    });
    await this.store.put(key, image);

    let candidates: PlateCandidate[];
    const cached = sampleHash ? this.sampleAnswers.get(sampleHash) : undefined;
    if (cached) candidates = cached;
    else {
      if (this.inFlight >= PlateService.MAX_IN_FLIGHT)
        return { status: 'unavailable', plateReadId: id, candidates: [] };
      this.inFlight++;
      try {
        candidates = await this.reader.read(image);
        if (sampleHash) this.sampleAnswers.set(sampleHash, candidates);
      } catch (e) {
        if (!(e instanceof ReaderUnavailable)) throw e;
        return { status: 'unavailable', plateReadId: id, candidates: [] };
      } finally {
        this.inFlight--;
      }
    }
    const top = candidates[0];
    if (top) {
      await this.db.withContext(
        toTenant(auth),
        (tx) =>
          tx.$executeRaw`UPDATE plate_read SET text_read = ${top.text}, confidence = ${top.confidence}::real, updated_at = now() WHERE id = ${id}::uuid`,
      );
      return { status: 'ok', plateReadId: id, candidates };
    }
    return { status: 'none', plateReadId: id, candidates: [] };
  }

  /** The guard confirmed (or edited) the text: remember what they confirmed, next to what the reader said. */
  async confirm(auth: AuthContext, plateReadId: string, text: string): Promise<void> {
    if (!uuid.safeParse(plateReadId).success) throw invalid('invalid_plate_read');
    const p = normalisePlate(text);
    if (!p.ok) throw invalid(`plate_${p.reason}`);
    await this.db.withContext(
      toTenant(auth),
      (tx) =>
        tx.$executeRaw`UPDATE plate_read SET text_confirmed = ${p.plate}, updated_at = now() WHERE id = ${plateReadId}::uuid AND text_confirmed IS NULL`,
    );
  }
}
