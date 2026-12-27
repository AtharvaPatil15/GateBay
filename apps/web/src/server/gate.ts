import type { Db, Limit, RevokedEvent, Tx } from '@gatebay/db';
import { dbErrorCode } from '@gatebay/db';
import { decide, type Basis, type Facts, type Result } from '@gatebay/decision';
import { AppError, conflict, forbidden, invalid, normalisePlate } from '@gatebay/shared';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';

/** An offline device may send events up to this old (PRD FR-13). The database enforces the same limit. */
export const BATCH_MAX = 200;

/** Less than this between the phone's clock and ours is travel time, not a wrong clock. */
const CLOCK_SLACK_MS = 60_000;
/** A clock further off than the replay window is not believed; its events are judged by the times they carry. */
const CLOCK_MAX_MS = 72 * 3600_000;

/** How far a phone's times must be moved, from its own clock at sending. 0 when unknown, close enough or unbelievable. */
export function clockShift(sentAt: unknown, now: Date): number {
  if (typeof sentAt !== 'string') return 0;
  return bounded(now.getTime() - Date.parse(sentAt));
}
function bounded(shift: number): number {
  const off = Math.abs(shift);
  return off > CLOCK_SLACK_MS && off <= CLOCK_MAX_MS ? shift : 0;
}
/** What an event says about the clock it was recorded with. Nonsense counts as absent: it must not cost the entry. */
const clockInput = {
  /** Measured by the phone for this event: the right time is `occurredAt` plus this. Takes the place of `sentAt`. */
  clockShiftMs: z.number().optional().catch(undefined),
  /** The phone cannot know (its page was reloaded in between). */
  clockUncertain: z.boolean().optional().catch(undefined),
};
const shiftOf = (e: { clockShiftMs?: number | undefined }, fromSentAt: number): number =>
  e.clockShiftMs === undefined ? fromSentAt : bounded(e.clockShiftMs);

const uuid = z.string().uuid();
const plateText = z.string().min(1).max(40);

/** What the guard screen shows after a lookup. The engine's answer plus the context needed to act on it. */
export interface Lookup {
  plate: string;
  outcome: Result['outcome'];
  reason: Result['reason'];
  flagged: boolean;
  alreadyInside: boolean;
  basis: Basis | null;
  company: { id: string; name: string } | null;
  usage: {
    buildingInside: number;
    totalBays: number;
    companyInside: number | null;
    companyLimit: number | null;
  };
  /** The window of the pass that was named, so the guard can tell a visitor who came too early from a stranger. */
  pass: { validFrom: Date; validTo: Date; when: 'before' | 'during' | 'after' } | null;
}

/** The status vocabulary of doc 04 (`/gate/events/batch`), plus the reasons an online entry is refused. */
export type EventStatus =
  | 'accepted'
  | 'accepted_flagged'
  | 'duplicate'
  | 'ask'
  | 'denied'
  | 'rejected_old'
  | 'rejected_future'
  | 'rejected_already_inside'
  | 'rejected_blocklisted'
  | 'rejected_basis'
  | 'rejected_reason'
  | 'rejected_over_limit'
  | 'rejected_gate'
  | 'rejected_device'
  | 'rejected_conflict'
  | 'invalid';

export interface EventResult {
  clientEventId: string;
  status: EventStatus;
  flagged: boolean;
  reason?: Result['reason'];
}

const eventInput = z.object({
  clientEventId: uuid,
  gateId: uuid,
  direction: z.enum(['IN', 'OUT']),
  plate: plateText,
  occurredAt: z.coerce.date().optional(),
  requestId: uuid.optional(),
  passId: uuid.optional(),
  ...clockInput,
});
export type EventInput = z.input<typeof eventInput>;

const refusalInput = z.object({
  clientEventId: uuid,
  gateId: uuid,
  plate: plateText,
  occurredAt: z.coerce.date().optional(),
  ...clockInput,
});

/** An entry as the phone keeps it (offline.ts). The gate, request and pass it names mean nothing for a revoked device. */
const savedEntry = z.object({
  clientEventId: uuid,
  plate: plateText,
  direction: z.enum(['IN', 'OUT']),
  kind: z.enum(['event', 'refusal']),
  occurredAt: z.coerce.date(),
});

type FactsJson = Omit<Facts, 'now' | 'request' | 'pass'> & {
  now: string;
  alreadyInside: boolean;
  request: (Omit<NonNullable<Facts['request']>, 'admitUntil'> & { admitUntil: string }) | null;
  pass:
    | (Omit<NonNullable<Facts['pass']>, 'validFrom' | 'validTo'> & {
        validFrom: string;
        validTo: string;
      })
    | null;
};

/** `-infinity` is how the database says "no admit_until yet": a time that has passed. */
const when = (s: string): Date => (s.endsWith('infinity') ? new Date(0) : new Date(s));

export function toFacts(j: FactsJson): Facts & { alreadyInside: boolean } {
  return {
    ...j,
    now: when(j.now),
    request: j.request && { ...j.request, admitUntil: when(j.request.admitUntil) },
    pass: j.pass && { ...j.pass, validFrom: when(j.pass.validFrom), validTo: when(j.pass.validTo) },
  };
}

/** Today's date in the building's time zone, as midnight UTC (how a DATE column is compared). Unknown zone: India. */
export function buildingDay(now: Date, timeZone: string): Date {
  const day = (zone: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  try {
    return new Date(day(timeZone));
  } catch {
    return new Date(day('Asia/Kolkata'));
  }
}

function requireGateUser(auth: AuthContext): string {
  if (!auth.buildingId || (auth.role !== 'guard' && auth.role !== 'building_manager'))
    throw forbidden();
  return auth.buildingId;
}

/** Admission reasons the database accepts as the claim of an entry. */
const ADMIT_REASON = new Set([
  'APPROVED_REQUEST',
  'PASS_VALID',
  'REG_ACTIVE_OK',
  'REG_OVER_LIMIT_WARN',
  'UNKNOWN_FLAG',
]);

/** 120 checks a minute per tablet (or per person without one): far above a busy gate, far below a script (doc 05). */
const LOOKUPS: Limit = { name: 'lookup', max: 120, seconds: 60 };

export class GateService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Advisory answer for a typed plate. A blocklist hit is recorded by the server as DENIED (PRD FR-11). */
  async lookup(
    auth: AuthContext,
    input: { plate: string; gateId: string; requestId?: string; passId?: string },
  ): Promise<Lookup> {
    requireGateUser(auth);
    const p = normalisePlate(input.plate);
    if (!p.ok) throw invalid(`plate_${p.reason}`);
    if (!uuid.safeParse(input.gateId).success) throw invalid('invalid_gate');
    if (input.requestId !== undefined && !uuid.safeParse(input.requestId).success)
      throw invalid('invalid_request');
    if (input.passId !== undefined && !uuid.safeParse(input.passId).success)
      throw invalid('invalid_pass');
    // One short round trip on top of the several a lookup makes. A malformed request never gets this far.
    if (!(await this.db.limits.take([LOOKUPS, auth.deviceId ?? auth.userId])))
      throw new AppError('too_many_checks', 429);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const facts = await this.facts(tx, p.plate, input, false);
      const result = decide(facts);
      // The same blocked plate checked again within two minutes is the same visit: one DENIED event, not one per tap
      // (known issue 26).
      const repeat =
        result.outcome === 'DENY' &&
        (await tx.gate_event.findFirst({
          where: {
            plate_norm: p.plate,
            result: 'DENIED',
            occurred_at: { gte: new Date(this.now().getTime() - 120_000) },
          },
          select: { id: true },
        }));
      if (result.outcome === 'DENY' && !facts.alreadyInside && !repeat) {
        await this.refuse(
          tx,
          auth,
          crypto.randomUUID(),
          input.gateId,
          p.plate,
          'DENIED',
          this.now(),
        );
      }
      return this.summary(tx, facts, result);
    });
  }

  /**
   * Records one entry or exit. The engine runs again here under the occupancy locks, so what the guard saw is
   * only a hint: the answer below is the server's. An ASK or DENY is reported, never admitted.
   * `offline` marks an event replayed from a device that had no network; those are recorded rather than refused.
   */
  async record(
    auth: AuthContext,
    raw: EventInput,
    offline = false,
    shiftMs = 0,
  ): Promise<EventResult> {
    requireGateUser(auth);
    const parsed = eventInput.safeParse(raw);
    const id = typeof raw?.clientEventId === 'string' ? raw.clientEventId : '';
    if (!parsed.success) return { clientEventId: id, status: 'invalid', flagged: false };
    const e = parsed.data;
    const p = normalisePlate(e.plate);
    if (!p.ok) return { clientEventId: e.clientEventId, status: 'invalid', flagged: false };
    // Only a replayed (offline) event carries the phone's time; an online entry happens now, whatever the phone clock says.
    const occurredAt =
      offline && e.occurredAt ? new Date(e.occurredAt.getTime() + shiftOf(e, shiftMs)) : this.now();
    // The very last date there is, moved a little further.
    if (Number.isNaN(occurredAt.getTime()))
      return { clientEventId: e.clientEventId, status: 'invalid', flagged: false };
    try {
      return await this.db.withContext(toTenant(auth), async (tx) => {
        if (e.direction === 'OUT') {
          const r = await this.commit(
            tx,
            auth,
            e,
            p.plate,
            'EXIT',
            null,
            false,
            occurredAt,
            offline,
          );
          return { clientEventId: e.clientEventId, status: r.status, flagged: r.flagged };
        }
        // A replay is judged at the time it happened: an approval that has run out since was good then.
        const facts = await this.facts(tx, p.plate, e, true, offline ? occurredAt : null);
        // A retry of an entry that already went through is a duplicate, not "already inside". Looked up under the lock,
        // so two copies sent at once see each other.
        const seen = await tx.gate_event.findFirst({
          where: { client_event_id: e.clientEventId },
          select: { flagged: true },
        });
        if (seen)
          return { clientEventId: e.clientEventId, status: 'duplicate', flagged: seen.flagged };
        const result = decide(facts);
        if (!offline) {
          if (facts.alreadyInside)
            return {
              clientEventId: e.clientEventId,
              status: 'rejected_already_inside',
              flagged: false,
              reason: result.reason,
            } as EventResult;
          if (result.outcome === 'DENY') {
            await this.refuse(
              tx,
              auth,
              crypto.randomUUID(),
              e.gateId,
              p.plate,
              'DENIED',
              occurredAt,
            );
            return {
              clientEventId: e.clientEventId,
              status: 'denied',
              flagged: false,
              reason: result.reason,
            };
          }
          if (result.outcome === 'ASK')
            return {
              clientEventId: e.clientEventId,
              status: 'ask',
              flagged: false,
              reason: result.reason,
            };
        }
        // Offline replay: if the rules no longer admit it, the event is still recorded (flagged) because the car is
        // already inside. It is sent without a basis, and the database works out whose car it is and the true reason.
        const reason = result.outcome === 'ALLOW' ? result.reason : 'UNKNOWN_FLAG';
        const basis = result.outcome === 'ALLOW' ? result.basis : null;
        const r = await this.commit(
          tx,
          auth,
          e,
          p.plate,
          reason,
          basis,
          result.flagged,
          occurredAt,
          offline,
        );
        return {
          clientEventId: e.clientEventId,
          status: r.status,
          flagged: r.flagged,
          reason: result.reason,
        };
      });
    } catch (err) {
      if (dbErrorCode(err) === '42501') throw forbidden();
      throw err;
    }
  }

  /** The guard turned the vehicle away (after an ASK, a decline, or by choice). */
  async turnAway(
    auth: AuthContext,
    raw: z.input<typeof refusalInput>,
    replay = false,
    sentAt?: unknown,
  ): Promise<EventResult> {
    requireGateUser(auth);
    const parsed = refusalInput.safeParse(raw);
    if (!parsed.success) throw invalid('invalid_event');
    const e = parsed.data;
    const p = normalisePlate(e.plate);
    if (!p.ok) throw invalid(`plate_${p.reason}`);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const status = await this.refuse(
        tx,
        auth,
        e.clientEventId,
        e.gateId,
        p.plate,
        'TURNED_AWAY',
        replay
          ? this.clampTime(e.occurredAt, shiftOf(e, clockShift(sentAt, this.now())))
          : this.now(),
      );
      return { clientEventId: e.clientEventId, status, flagged: false };
    });
  }

  /** A replayed refusal keeps the phone's time, but never later than now or earlier than the 72-hour window. */
  private clampTime(at: Date | undefined, shiftMs: number): Date {
    const now = this.now();
    const t = new Date(at ? at.getTime() + shiftMs : NaN);
    if (Number.isNaN(t.getTime())) return now;
    const lo = new Date(now.getTime() - 72 * 3600_000);
    return t > now ? now : t < lo ? lo : t;
  }

  /**
   * Offline sync: events in the order the device made them. Each is its own transaction, so one bad event never blocks
   * the rest. `sentAt` is the phone's clock when it sent them: every time in the batch is moved by how wrong it is,
   * except for an event that brings its own correction.
   */
  async batch(auth: AuthContext, events: EventInput[], sentAt?: unknown): Promise<EventResult[]> {
    requireGateUser(auth);
    if (!Array.isArray(events) || events.length > BATCH_MAX) throw invalid('batch_too_large');
    const shift = clockShift(sentAt, this.now());
    const out: EventResult[] = [];
    for (const ev of events) {
      try {
        out.push(await this.record(auth, ev, true, shift));
      } catch (e) {
        // A value the database cannot hold (SQLSTATE class 22) will never succeed. Failing the whole batch would make
        // the phone retry it for ever and hold back every entry behind it.
        if (!dbErrorCode(e)?.startsWith('22')) throw e;
        out.push({ clientEventId: String(ev.clientEventId), status: 'invalid', flagged: false });
      }
    }
    return out;
  }

  /**
   * What a phone still held when its device was revoked (PRD FR-3): listed for the manager, never put in the gate log.
   * The caller is not signed in any more; the database checks that the session ended together with its device.
   */
  async quarantine(tokenHash: string, entries: unknown): Promise<void> {
    if (!Array.isArray(entries) || entries.length > BATCH_MAX) throw invalid('batch_too_large');
    const events: RevokedEvent[] = [];
    for (const raw of entries) {
      const e = savedEntry.safeParse(raw);
      const p = e.success ? normalisePlate(e.data.plate) : null;
      // The phone saves only entries it has checked, so anything else did not come from it.
      if (!e.success || !p?.ok) throw invalid('invalid_event');
      events.push({
        id: e.data.clientEventId,
        plate: p.plate,
        direction: e.data.kind === 'refusal' ? null : e.data.direction,
        at: e.data.occurredAt,
      });
    }
    const r = await this.db.anonymous.quarantine(tokenHash, events);
    if (r === 'refused') throw new AppError('unauthenticated', 401);
    if (r === 'full') throw conflict('revoked_full');
  }

  /** Vehicles inside now, longest first. */
  async inside(auth: AuthContext) {
    requireGateUser(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.vehicle_inside.findMany({
        select: {
          plate_norm: true,
          since: true,
          company_counted: true,
          company: { select: { name: true } },
        },
        orderBy: { since: 'asc' },
        take: 500,
      });
      return rows.map((r) => ({
        plate: r.plate_norm,
        since: r.since,
        company: r.company?.name ?? null,
        registered: r.company_counted,
      }));
    });
  }

  /** Plates a gate phone may keep for offline use: active vehicles of active companies, plate and company name only (PRD FR-13). */
  async offlineCache(auth: AuthContext) {
    requireGateUser(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const b = await tx.building.findFirst({ select: { timezone: true } });
      const today = buildingDay(this.now(), b?.timezone ?? 'Asia/Kolkata');
      const rows = await tx.vehicle.findMany({
        where: {
          active: true,
          company: { status: 'ACTIVE' },
          OR: [{ valid_until: null }, { valid_until: { gte: today } }],
        },
        select: { plate_norm: true, company: { select: { name: true } } },
        orderBy: { plate_norm: 'asc' },
        take: 20_000,
      });
      return rows.map((r) => ({ plate: r.plate_norm, company: r.company.name }));
    });
  }

  /** Gates and live counters for the guard screen header. */
  async board(auth: AuthContext) {
    requireGateUser(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const [gates, building, b, companies] = await Promise.all([
        tx.gate.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
        tx.building_occupancy.findFirst({ select: { inside_total: true } }),
        tx.building.findFirst({ select: { total_bays: true, timezone: true } }),
        tx.company.findMany({
          where: { status: 'ACTIVE' },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return {
        gates,
        companies,
        inside: building?.inside_total ?? 0,
        totalBays: b?.total_bays ?? 0,
        timeZone: b?.timezone ?? 'Asia/Kolkata',
      };
    });
  }

  // ------------------------------------------------------------ internals

  private async facts(
    tx: Tx,
    plate: string,
    ref: { requestId?: string | undefined; passId?: string | undefined },
    lock: boolean,
    at: Date | null = null,
  ) {
    const rows = await tx.$queryRaw<{ f: FactsJson }[]>`
      SELECT gate_facts(${plate}, ${ref.requestId ?? null}::uuid, ${ref.passId ?? null}::uuid, ${lock}, ${at}::timestamptz) AS f`;
    const f = toFacts(rows[0]!.f);
    // Passes and requests are named by the caller, so a non-uuid is refused before it reaches the database.
    return f;
  }

  private async summary(tx: Tx, f: Facts & { alreadyInside: boolean }, r: Result): Promise<Lookup> {
    const companyId = f.vehicle?.company.id ?? null;
    const company = companyId
      ? await tx.company.findFirst({ where: { id: companyId }, select: { id: true, name: true } })
      : null;
    return {
      plate: f.plate,
      outcome: r.outcome,
      reason: r.reason,
      flagged: r.flagged,
      alreadyInside: f.alreadyInside,
      basis: r.basis,
      company,
      usage: {
        buildingInside: f.buildingInside,
        totalBays: f.settings.totalBays,
        companyInside: f.vehicle?.company.inside ?? null,
        companyLimit: f.vehicle?.company.bayLimit ?? null,
      },
      pass: f.pass && {
        validFrom: f.pass.validFrom,
        validTo: f.pass.validTo,
        when: f.now < f.pass.validFrom ? 'before' : f.now < f.pass.validTo ? 'during' : 'after',
      },
    };
  }

  private async commit(
    tx: Tx,
    auth: AuthContext,
    e: z.infer<typeof eventInput>,
    plate: string,
    reason: string,
    basis: Basis | null,
    flagged: boolean,
    occurredAt: Date,
    offline: boolean,
  ): Promise<{ status: EventStatus; flagged: boolean }> {
    if (e.direction === 'IN' && !ADMIT_REASON.has(reason)) throw invalid('invalid_reason');
    const rows = await tx.$queryRaw<{ out_status: string; out_flagged: boolean | null }[]>`
      SELECT * FROM gate_commit(${e.clientEventId}::uuid, ${e.gateId}::uuid, ${auth.deviceId}::uuid,
        ${e.direction}::gate_direction, ${plate}, ${reason}, ${flagged}, ${basis?.kind ?? null}, ${basis?.id ?? null}::uuid,
        ${occurredAt}::timestamptz, ${offline}, ${offline && e.clockUncertain === true})`;
    const r = rows[0]!;
    return { status: r.out_status as EventStatus, flagged: r.out_flagged ?? false };
  }

  private async refuse(
    tx: Tx,
    auth: AuthContext,
    clientEventId: string,
    gateId: string,
    plate: string,
    kind: 'DENIED' | 'TURNED_AWAY',
    occurredAt: Date,
  ): Promise<EventStatus> {
    const rows = await tx.$queryRaw<{ out_status: string }[]>`
      SELECT * FROM gate_refuse(${clientEventId}::uuid, ${gateId}::uuid, ${auth.deviceId}::uuid, ${plate}, ${kind},
        ${occurredAt}::timestamptz)`;
    return rows[0]!.out_status as EventStatus;
  }
}
