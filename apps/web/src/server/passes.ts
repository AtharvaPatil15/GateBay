import { AppError, passMessage } from '@gatebay/shared';
import { dbErrorCode, queuePassMessage, type Db, type Limit, type LimitUse } from '@gatebay/db';
import {
  conflict,
  forbidden,
  hashToken,
  hmac,
  invalid,
  normalisePlate,
  notFound,
} from '@gatebay/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';
import { dateTimeText, rangeText, zonedInstant } from '../lib/time';

const uuid = z.string().uuid();

/** How far ahead a pass may start and how long it may last. `pass_create` enforces the same limits. */
export const PASS_AHEAD_DAYS = 90;
export const PASS_MAX_DAYS = 31;
const DAY = 24 * 3600_000;
/** A form that was open for a few minutes still says the minute it was opened. */
const START_GRACE_MS = 5 * 60_000;
/** A window of 31 days by the calendar has an hour more in it when the clocks go back. */
const CLOCK_CHANGE_MS = 3600_000;
export const PASS_PAGE = 50;

const input = z.object({
  companyId: z.string().uuid().optional(),
  visitorName: z.string().trim().min(1).max(60),
  phone: z.string().trim().max(20).optional(),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  plate: z.string().trim().max(40).optional(),
  validFrom: z.coerce.date().optional(),
  validTo: z.coerce.date(),
  maxEntries: z.coerce.number().int().min(1).max(50).default(1),
  /** True when the person saw the existing pass and still wants a new one. */
  forceNew: z.boolean().default(false),
});
export type PassInput = z.input<typeof input>;

export interface PassView {
  id: string;
  visitorName: string;
  plate: string | null;
  validFrom: Date;
  validTo: Date;
  maxEntries: number;
  entriesUsed: number;
  status: 'ACTIVE' | 'USED' | 'EXPIRED' | 'REVOKED';
  /** Active, but its time has not come yet. */
  upcoming: boolean;
  company: string;
  /** The visitor's link and six-digit code, worked out again from the id. For the creator to share. */
  link: string;
  code: string;
}

/**
 * The window the pass form asks for, in the building's time zone. No start means now. An end, when given, replaces the
 * number of hours. In the hour that happens twice a pass starts at the first and ends at the second, so it is never
 * shorter than what was typed.
 */
export function passWindow(
  a: { starts: string; hours: string; ends: string },
  timeZone: string,
  now: Date,
): { validFrom: Date; validTo: Date } {
  const from = a.starts ? zonedInstant(a.starts, timeZone, 'first') : now;
  if (!from) throw invalid('invalid_pass', ['starts']);
  if (a.ends) {
    const to = zonedInstant(a.ends, timeZone, 'last');
    if (!to) throw invalid('invalid_pass', ['ends']);
    return { validFrom: from, validTo: to };
  }
  const hours = /^\d{1,3}$/.test(a.hours.trim()) ? Number(a.hours) : 0;
  if (hours < 1 || hours > PASS_MAX_DAYS * 24) throw invalid('invalid_pass', ['hours']);
  return { validFrom: from, validTo: new Date(from.getTime() + hours * 3600_000) };
}

/** The token is worked out from the pass id and the app secret, so a link can be shown again without being stored. */
export const tokenFor = (secret: string, passId: string): string =>
  Buffer.from(hmac(secret, `passtoken:${passId}`), 'hex').toString('base64url');

/** The six-digit code is derived from the token, so the pass page can show it without storing it. */
export const codeFor = (secret: string, token: string): string => {
  const n = parseInt(hmac(secret, `passcode:${token}`).slice(0, 8), 16) % 1_000_000;
  return String(n).padStart(6, '0');
};
const codeKey = (secret: string, buildingId: string, code: string) =>
  hmac(secret, `pass:${buildingId}:${code}`);

/** Wrong codes and tokens per person: six digits are guessable, so ten misses in five minutes stop the guessing. */
const MISSES: Limit = { name: 'pass-miss', max: 10, seconds: 5 * 60 };

/** Visitor passes (FR-19 to FR-22). Created by a company admin or the manager; shown to the visitor by a link. */
export class PassService {
  constructor(
    private readonly db: Db,
    private readonly secret: string,
    private readonly appUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Creates a pass, or, unless `forceNew`, returns an existing active pass for the same visitor name and company
   * whose window touches the same day (FR-22). The link and code are returned only here: they are not stored.
   */
  async create(
    auth: AuthContext,
    raw: PassInput,
  ): Promise<
    { existing: true; pass: PassView } | { existing: false; id: string; link: string; code: string }
  > {
    if (!auth.buildingId || (auth.role !== 'company_admin' && auth.role !== 'building_manager'))
      throw forbidden();
    const parsed = input.safeParse(raw);
    if (!parsed.success)
      throw invalid(
        'invalid_pass',
        parsed.error.issues.map((i) => i.path.join('.')),
      );
    const p = parsed.data;
    const companyId = auth.role === 'company_admin' ? auth.companyId : (p.companyId ?? null);
    if (!companyId) throw invalid('company_required');
    let plate: string | null = null;
    if (p.plate) {
      const n = normalisePlate(p.plate);
      if (!n.ok) throw invalid(`plate_${n.reason}`);
      plate = n.plate;
    }
    const now = this.now().getTime();
    const from = p.validFrom ?? this.now();
    const length = p.validTo.getTime() - from.getTime();
    if (from.getTime() < now - START_GRACE_MS) throw invalid('invalid_pass', ['past']);
    if (from.getTime() > now + PASS_AHEAD_DAYS * DAY) throw invalid('invalid_pass', ['ahead']);
    if (length <= 0 || p.validTo.getTime() <= now) throw invalid('invalid_pass', ['validTo']);
    if (length > PASS_MAX_DAYS * DAY + CLOCK_CHANGE_MS) throw invalid('invalid_pass', ['length']);
    const buildingId = auth.buildingId;

    if (!p.forceNew) {
      const found = await this.findExisting(auth, companyId, p.visitorName, from, p.validTo);
      if (found) return { existing: true, pass: found };
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const id = randomUUID();
      const token = tokenFor(this.secret, id);
      const code = codeFor(this.secret, token);
      const rows = await this.db.withContext(
        toTenant(auth),
        (tx) =>
          tx.$queryRaw<{ out_status: string; out_id: string | null }[]>`
          SELECT * FROM pass_create(${id}::uuid, ${companyId}::uuid, ${p.visitorName}, ${p.phone ?? null}, ${p.email || null},
            ${plate}, ${from}::timestamptz, ${p.validTo}::timestamptz, ${p.maxEntries},
            ${codeKey(this.secret, buildingId, code)}, ${hashToken(token)})`,
      );
      const r = rows[0]!;
      if (r.out_status === 'code_taken') continue;
      if (r.out_status === 'invalid') throw invalid('invalid_pass');
      if (r.out_status === 'company_unavailable') throw invalid('company_unavailable');
      const link = `${this.appUrl.replace(/\/$/, '')}/p/${token}`;
      await this.deliver(auth, companyId, r.out_id!, p, link, from);
      return { existing: false, id: r.out_id!, link, code };
    }
    throw conflict('code_unavailable');
  }

  private async findExisting(
    auth: AuthContext,
    companyId: string,
    name: string,
    from: Date,
    to: Date,
  ): Promise<PassView | null> {
    const rows = await this.db.withContext(toTenant(auth), (tx) =>
      tx.visitor_pass.findMany({
        where: {
          company_id: companyId,
          status: 'ACTIVE',
          visitor_name: { equals: name, mode: 'insensitive' },
          valid_from: { lt: to },
          valid_to: { gt: from },
        },
        select: this.select,
        orderBy: { created_at: 'desc' },
        take: 1,
      }),
    );
    return rows[0] ? this.view(rows[0]) : null;
  }

  /** The visitor gets the link by email or SMS if the admin gave one. Queued like any other message; fakes only. */
  private async deliver(
    auth: AuthContext,
    companyId: string,
    passId: string,
    p: {
      visitorName: string;
      email?: string | undefined;
      phone?: string | undefined;
      validTo: Date;
    },
    link: string,
    from: Date,
  ): Promise<void> {
    if (!p.email && !p.phone) return;
    await this.db.withContext(toTenant(auth), async (tx) => {
      const [company, building] = await Promise.all([
        tx.company.findFirst({
          where: { id: companyId },
          select: { name: true },
        }),
        tx.building.findFirst({ select: { name: true, timezone: true } }),
      ]);
      const zone = building?.timezone ?? 'Asia/Kolkata';
      const msg = passMessage({
        visitor: p.visitorName.split(' ')[0]!,
        company: company?.name ?? 'The company',
        building: building?.name ?? '',
        link,
        validFrom: `${dateTimeText(from, zone)} (${zone})`,
        validTo: `${dateTimeText(p.validTo, zone)} (${zone})`,
      });
      await queuePassMessage(
        tx,
        passId,
        msg,
        `${msg.subject}, ${rangeText(from, p.validTo, zone)}. ${link}`,
      );
    });
  }

  private readonly select = {
    id: true,
    visitor_name: true,
    plate_norm: true,
    valid_from: true,
    valid_to: true,
    max_entries: true,
    entries_used: true,
    status: true,
    company: { select: { name: true } },
  } as const;

  private view(r: {
    id: string;
    visitor_name: string;
    plate_norm: string | null;
    valid_from: Date;
    valid_to: Date;
    max_entries: number;
    entries_used: number;
    status: PassView['status'];
    company: { name: string };
  }): PassView {
    const expired = r.status === 'ACTIVE' && r.valid_to <= this.now();
    const token = tokenFor(this.secret, r.id);
    return {
      link: `${this.appUrl.replace(/\/$/, '')}/p/${token}`,
      code: codeFor(this.secret, token),
      id: r.id,
      visitorName: r.visitor_name,
      plate: r.plate_norm,
      validFrom: r.valid_from,
      validTo: r.valid_to,
      maxEntries: r.max_entries,
      entriesUsed: r.entries_used,
      status: expired ? 'EXPIRED' : r.status,
      upcoming: r.status === 'ACTIVE' && r.valid_from > this.now(),
      company: r.company.name,
    };
  }

  /** What the pass form starts with, and the clock it uses. Every building sets its own (AC-SET-4). */
  async formDefaults(
    auth: AuthContext,
  ): Promise<{ hours: number; entries: number; timeZone: string }> {
    const b = await this.db.withContext(toTenant(auth), (tx) =>
      tx.building.findFirst({
        select: { pass_default_hours: true, pass_default_entries: true, timezone: true },
      }),
    );
    if (!b) throw forbidden();
    return {
      hours: b.pass_default_hours,
      entries: b.pass_default_entries,
      timeZone: b.timezone,
    };
  }

  /**
   * One page of passes: those that still open the gate first, then the rest, newest first in each part. An old active
   * pass can so always be found and revoked. A page past the end is the last page.
   */
  async list(
    auth: AuthContext,
    q: { search?: string; page?: number } = {},
  ): Promise<{ rows: PassView[]; total: number; page: number; pageSize: number }> {
    if (!auth.buildingId || (auth.role !== 'company_admin' && auth.role !== 'building_manager'))
      throw forbidden();
    // The database refuses a NUL character; replaced, the search simply matches nothing.
    const search = (q.search ?? '').replaceAll('\u0000', '\uFFFD').trim().slice(0, 60);
    const plate = search.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const match = search
      ? {
          OR: [
            // % and _ are typed letters here, not wildcards
            {
              visitor_name: {
                contains: search.replace(/[\\%_]/g, '\\$&'),
                mode: 'insensitive' as const,
              },
            },
            ...(plate ? [{ plate_norm: { contains: plate } }] : []),
          ],
        }
      : {};
    const active = { status: 'ACTIVE' as const, valid_to: { gt: this.now() } };
    const parts = [{ AND: [match, active] }, { AND: [match, { NOT: active }] }];
    return this.db.withContext(toTenant(auth), async (tx) => {
      const live = await tx.visitor_pass.count({ where: parts[0]! });
      const total = live + (await tx.visitor_pass.count({ where: parts[1]! }));
      const page = Math.min(Math.max(q.page ?? 1, 1), Math.max(Math.ceil(total / PASS_PAGE), 1));
      const from = (page - 1) * PASS_PAGE;
      const read = (where: (typeof parts)[number], skip: number, take: number) =>
        take <= 0
          ? []
          : tx.visitor_pass.findMany({
              where,
              select: this.select,
              orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
              skip,
              take,
            });
      const first = await read(parts[0]!, from, Math.min(live - from, PASS_PAGE));
      const rest = await read(parts[1]!, Math.max(from - live, 0), PASS_PAGE - first.length);
      return {
        rows: [...first, ...rest].map((r) => this.view(r)),
        total,
        page,
        pageSize: PASS_PAGE,
      };
    });
  }

  /** One pass the caller may see; null for anything else. */
  async get(auth: AuthContext, id: string): Promise<PassView | null> {
    if (!auth.buildingId || (auth.role !== 'company_admin' && auth.role !== 'building_manager'))
      throw forbidden();
    if (!uuid.safeParse(id).success) return null;
    const r = await this.db.withContext(toTenant(auth), (tx) =>
      tx.visitor_pass.findFirst({ where: { id }, select: this.select }),
    );
    return r ? this.view(r) : null;
  }

  async revoke(auth: AuthContext, id: string): Promise<boolean> {
    if (!uuid.safeParse(id).success) throw notFound();
    if (!auth.buildingId || (auth.role !== 'company_admin' && auth.role !== 'building_manager'))
      throw forbidden();
    try {
      return await this.db.withContext(toTenant(auth), async (tx) => {
        const r = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pass_revoke(${id}::uuid) AS ok`;
        return r[0]!.ok;
      });
    } catch (e) {
      // A pass of another company, or one that does not exist, looks the same. Any other failure is a real one.
      if (dbErrorCode(e) === '42501') throw notFound();
      throw e;
    }
  }

  /** The visitor's page. The code is worked out from the token in the link. */
  async page(token: string) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const p = await this.db.anonymous.passPage(hashToken(token));
    return p ? { ...p, code: codeFor(this.secret, token) } : null;
  }

  /** Guard: the pass named by a typed six-digit code or a scanned token, or null. */
  async resolve(
    auth: AuthContext,
    entry: { code?: string; token?: string },
  ): Promise<string | null> {
    if (!auth.buildingId || (auth.role !== 'guard' && auth.role !== 'building_manager'))
      throw forbidden();
    // Counted before the lookup, so a burst of parallel guesses cannot all pass; a pass that is found gives the attempt
    // back.
    const miss: LimitUse = [MISSES, auth.deviceId ?? auth.userId];
    if (!(await this.db.limits.take(miss))) throw new AppError('too_many_checks', 429);
    const hit = async (id: string | null): Promise<string | null> => {
      if (id) await this.db.limits.refund(miss);
      return id;
    };
    if (entry.token) {
      if (entry.token.length < 20 || entry.token.length > 100) return hit(null);
      const r = await this.db.anonymous.resolvePassToken(hashToken(entry.token));
      return hit(r && r.buildingId === auth.buildingId ? r.passId : null);
    }
    const code = (entry.code ?? '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) return hit(null);
    const key = codeKey(this.secret, auth.buildingId, code);
    const r = await this.db.withContext(
      toTenant(auth),
      (tx) => tx.$queryRaw<{ id: string | null }[]>`SELECT pass_resolve_code(${key}) AS id`,
    );
    return hit(r[0]?.id ?? null);
  }
}
