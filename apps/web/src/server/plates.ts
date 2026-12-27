import { appendAudit, imageKey, type Db, type ImageStore } from '@gatebay/db';
import { AppError, forbidden, invalid, normalisePlate, notFound } from '@gatebay/shared';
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

/** What a manager is shown about the photo behind a gate event. The storage key stays on the server. */
export interface EventPhoto {
  eventId: string;
  plate: string;
  at: Date;
  gate: string;
  textRead: string | null;
  confidence: number | null;
  textConfirmed: string | null;
  deleteAfter: Date | null;
  state: 'ok' | 'deleted' | 'unreadable';
}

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
      await tx.$executeRaw`INSERT INTO plate_read (id, building_id, user_id, device_id, image_key, delete_after)
        VALUES (${id}::uuid, ${auth.buildingId}::uuid, ${auth.userId}::uuid, ${auth.deviceId}::uuid, ${key},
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

  /**
   * Notes which gate event a photo led to, after the event is saved. One conditional update: the same guard or phone took
   * the photo and recorded the event, in this building (row level security), for the plate the guard confirmed, within
   * three hours (a company may take up to two to answer), and neither already has a partner. Anything else changes
   * nothing. An entry made offline never reached the lookup, so its plate is also what the guard confirmed.
   */
  async link(auth: AuthContext, plateReadId: string, clientEventId: string): Promise<boolean> {
    if (!uuid.safeParse(plateReadId).success || !uuid.safeParse(clientEventId).success)
      return false;
    const n = await this.db.withContext(
      toTenant(auth),
      (tx) => tx.$executeRaw`
        UPDATE plate_read r
           SET gate_event_id = e.id, text_confirmed = coalesce(r.text_confirmed, e.plate_norm), updated_at = now()
          FROM gate_event e
         WHERE r.id = ${plateReadId}::uuid AND r.gate_event_id IS NULL
           AND e.client_event_id = ${clientEventId}::uuid AND e.building_id = r.building_id
           AND (r.user_id = ${auth.userId}::uuid OR r.device_id = ${auth.deviceId}::uuid)
           AND (e.guard_user_id = ${auth.userId}::uuid OR e.device_id = ${auth.deviceId}::uuid)
           AND (r.text_confirmed IS NULL OR r.text_confirmed = e.plate_norm)
           AND r.created_at BETWEEN e.occurred_at - interval '3 hours' AND e.occurred_at + interval '10 minutes'
           AND NOT EXISTS (SELECT 1 FROM plate_read o WHERE o.gate_event_id = e.id)`,
    );
    return n === 1;
  }

  /** The photo behind a gate event, for the manager of that building only. The picture itself comes from `image`. */
  async photo(auth: AuthContext, eventId: string): Promise<EventPhoto> {
    const { image_key, gate_event, ...r } = await this.linkedRead(auth, eventId);
    return {
      eventId,
      plate: gate_event!.plate_norm,
      at: gate_event!.occurred_at,
      gate: gate_event!.gate.name,
      textRead: r.text_read,
      confidence: r.confidence,
      textConfirmed: r.text_confirmed,
      deleteAfter: r.delete_after,
      state: !image_key ? 'deleted' : (await this.open(image_key)) ? 'ok' : 'unreadable',
    };
  }

  /** The decrypted JPEG. Every view is written to the audit log first; if that fails, nothing is shown. */
  async image(auth: AuthContext, eventId: string): Promise<Buffer> {
    const r = await this.linkedRead(auth, eventId);
    if (!r.image_key) throw notFound('photo_deleted');
    const bytes = await this.open(r.image_key);
    if (!bytes) throw notFound('photo_unreadable');
    await this.db.withContext(toTenant(auth), (tx) =>
      appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId: auth.buildingId,
        action: 'photo.viewed',
        subjectType: 'gate_event',
        subjectId: eventId,
        detail: {},
      }),
    );
    return bytes;
  }

  private async linkedRead(auth: AuthContext, eventId: string) {
    if (!auth.buildingId || auth.role !== 'building_manager') throw forbidden();
    if (!uuid.safeParse(eventId).success) throw notFound();
    const row = await this.db.withContext(toTenant(auth), (tx) =>
      tx.plate_read.findFirst({
        where: { gate_event_id: eventId },
        select: {
          image_key: true,
          text_read: true,
          confidence: true,
          text_confirmed: true,
          delete_after: true,
          gate_event: {
            select: { plate_norm: true, occurred_at: true, gate: { select: { name: true } } },
          },
        },
      }),
    );
    if (!row?.gate_event) throw notFound();
    return row;
  }

  /** Null when the file is gone, damaged, or was written with a secret this server no longer has. */
  private async open(key: string): Promise<Buffer | null> {
    try {
      return await this.store.get(key);
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
      console.error(`stored photo could not be opened: ${why}`);
      return null;
    }
  }
}
