import { appendAudit, dbErrorCode, type Db, type Tx } from '@gatebay/db';
import { conflict, csvRow, forbidden, invalid, normalisePlate, notFound } from '@gatebay/shared';
import { z } from 'zod';
import { isoLocal, laterText, zoneOffsetMs } from '../lib/time';
import { toTenant, type AuthContext } from './auth/types';

/** A vehicle inside for longer than this is shown as an overstay on the overview. */
export const OVERSTAY_HOURS = 12;
export const LOG_PAGE = 50;
export const EXPORT_MAX = 5000;

const uuid = z.string().uuid();

const settingsInput = z
  .object({
    totalBays: z.number().int().min(0).max(100_000),
    quotaMode: z.enum(['WARN', 'BLOCK']),
    unknownPolicy: z.enum(['REQUIRE_APPROVAL', 'ADMIT_AND_FLAG']),
    escalationMinutes: z.number().int().min(1).max(30),
    smsAfterMinutes: z.number().int().min(0).max(30),
    hardTimeoutMinutes: z.number().int().min(5).max(120),
    autoCloseHours: z.number().int().min(6).max(48),
    approvalWindowMinutes: z.number().int().min(15).max(1440),
    passDefaultHours: z.number().int().min(1).max(168),
    passDefaultEntries: z.number().int().min(1).max(50),
    photoRetentionDays: z.number().int().min(1).max(90),
    eventRetentionMonths: z.number().int().min(1).max(36),
  })
  .refine((s) => s.hardTimeoutMinutes > s.escalationMinutes, 'timeout_order');
export type Settings = z.infer<typeof settingsInput>;

function requireManager(auth: AuthContext): string {
  if (!auth.buildingId || auth.role !== 'building_manager') throw forbidden();
  return auth.buildingId;
}
function requireReader(auth: AuthContext): string {
  if (!auth.buildingId || (auth.role !== 'building_manager' && auth.role !== 'company_admin'))
    throw forbidden();
  return auth.buildingId;
}

export interface LogFilter {
  /** Calendar days (YYYY-MM-DD) in the building's own time zone; turned into instants when the query runs. */
  fromDay?: string;
  toDay?: string;
  from?: Date;
  to?: Date;
  companyId?: string;
  result?: 'ALLOWED' | 'ALLOWED_FLAGGED' | 'DENIED' | 'TURNED_AWAY' | 'AUTO_CLOSED';
  flaggedOnly?: boolean;
  /** All or part of a plate, letters and digits only. */
  plate?: string;
  cursor?: string;
}

const RESULTS = ['ALLOWED', 'ALLOWED_FLAGGED', 'DENIED', 'TURNED_AWAY', 'AUTO_CLOSED'] as const;

/** The first instant (or the last millisecond) of a calendar day in a time zone. An unknown zone falls back to India. */
export function zonedDayBound(day: string, tz: string, edge: 'start' | 'end'): Date {
  let zone = tz;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    zone = 'Asia/Kolkata';
  }
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const local = Date.UTC(y, m - 1, d + (edge === 'end' ? 1 : 0));
  // Two passes settle the offset on days where it changes (daylight saving).
  let at = local - zoneOffsetMs(zone, local);
  at = local - zoneOffsetMs(zone, at);
  return new Date(edge === 'end' ? at - 1 : at);
}

/** Parses the filters that arrive as plain strings from a URL. Anything unusable is dropped, never trusted. */
export function parseLogFilter(q: Record<string, string | undefined>): LogFilter {
  const f: LogFilter = {};
  const day = /^\d{4}-\d{2}-\d{2}$/;
  // Days are kept as text and meet the building's time zone when the query runs. An impossible date such as
  // 2026-02-31 is dropped.
  const real = (v: string): boolean => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  };
  if (q.from && day.test(q.from) && real(q.from)) f.fromDay = q.from;
  if (q.to && day.test(q.to) && real(q.to)) f.toDay = q.to;
  if (q.company && uuid.safeParse(q.company).success) f.companyId = q.company;
  if (q.result && (RESULTS as readonly string[]).includes(q.result))
    f.result = q.result as NonNullable<LogFilter['result']>;
  if (q.flagged === '1') f.flaggedOnly = true;
  const plate = (q.plate ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
  if (plate) f.plate = plate;
  if (q.cursor) f.cursor = q.cursor;
  return f;
}

export class BuildingService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------ settings

  async getSettings(auth: AuthContext): Promise<Settings> {
    requireManager(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const b = await tx.building.findFirst({
        select: {
          total_bays: true,
          quota_mode: true,
          unknown_policy: true,
          escalation_minutes: true,
          sms_after_minutes: true,
          hard_timeout_minutes: true,
          auto_close_hours: true,
          approval_window_minutes: true,
          pass_default_hours: true,
          pass_default_entries: true,
          photo_retention_days: true,
          event_retention_months: true,
        },
      });
      if (!b) throw notFound();
      return {
        totalBays: b.total_bays,
        quotaMode: b.quota_mode,
        unknownPolicy: b.unknown_policy,
        escalationMinutes: b.escalation_minutes,
        smsAfterMinutes: b.sms_after_minutes,
        hardTimeoutMinutes: b.hard_timeout_minutes,
        autoCloseHours: b.auto_close_hours,
        approvalWindowMinutes: b.approval_window_minutes,
        passDefaultHours: b.pass_default_hours,
        passDefaultEntries: b.pass_default_entries,
        photoRetentionDays: b.photo_retention_days,
        eventRetentionMonths: b.event_retention_months,
      };
    });
  }

  async updateSettings(auth: AuthContext, input: unknown): Promise<void> {
    const buildingId = requireManager(auth);
    const p = settingsInput.safeParse(input);
    if (!p.success)
      throw invalid(
        'invalid_settings',
        p.error.issues.map((i) => i.path.join('.')),
      );
    const s = p.data;
    await this.db.withContext(toTenant(auth), async (tx) => {
      const r = await tx.building.updateMany({
        where: { id: buildingId },
        data: {
          total_bays: s.totalBays,
          quota_mode: s.quotaMode,
          unknown_policy: s.unknownPolicy,
          escalation_minutes: s.escalationMinutes,
          sms_after_minutes: s.smsAfterMinutes,
          hard_timeout_minutes: s.hardTimeoutMinutes,
          auto_close_hours: s.autoCloseHours,
          approval_window_minutes: s.approvalWindowMinutes,
          pass_default_hours: s.passDefaultHours,
          pass_default_entries: s.passDefaultEntries,
          photo_retention_days: s.photoRetentionDays,
          event_retention_months: s.eventRetentionMonths,
        },
      });
      if (r.count === 0) throw notFound();
      await this.audit(tx, auth, 'settings.updated', 'building', buildingId, s);
    });
  }

  // ------------------------------------------------------------ gates

  async listGates(auth: AuthContext) {
    requireManager(auth);
    return this.db.withContext(toTenant(auth), (tx) =>
      tx.gate.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 100 }),
    );
  }

  async addGate(auth: AuthContext, name: string): Promise<void> {
    const buildingId = requireManager(auth);
    const n = z.string().trim().min(1).max(60).safeParse(name);
    if (!n.success) throw invalid('invalid_gate_name');
    await this.db.withContext(toTenant(auth), async (tx) => {
      try {
        const g = await tx.gate.create({
          data: { building_id: buildingId, name: n.data },
          select: { id: true },
        });
        await this.audit(tx, auth, 'gate.created', 'gate', g.id, {});
      } catch (e) {
        if (dbErrorCode(e) === '23505') throw conflict('gate_name_in_use');
        throw e;
      }
    });
  }

  async renameGate(auth: AuthContext, id: string, name: string): Promise<void> {
    requireManager(auth);
    const n = z.string().trim().min(1).max(60).safeParse(name);
    if (!n.success || !uuid.safeParse(id).success) throw invalid('invalid_gate_name');
    await this.db.withContext(toTenant(auth), async (tx) => {
      try {
        const r = await tx.gate.updateMany({ where: { id }, data: { name: n.data } });
        if (r.count === 0) throw notFound();
        await this.audit(tx, auth, 'gate.renamed', 'gate', id, {});
      } catch (e) {
        if (dbErrorCode(e) === '23505') throw conflict('gate_name_in_use');
        throw e;
      }
    });
  }

  // ------------------------------------------------------------ blocklist

  async listBlocklist(auth: AuthContext) {
    requireManager(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.blocklist_entry.findMany({
        select: { id: true, plate_norm: true, reason: true, created_at: true },
        orderBy: { created_at: 'desc' },
        take: 500,
      });
      return rows.map((r) => ({
        id: r.id,
        plate: r.plate_norm,
        reason: r.reason,
        createdAt: r.created_at,
      }));
    });
  }

  async addToBlocklist(
    auth: AuthContext,
    input: { plate: string; reason?: string },
  ): Promise<void> {
    const buildingId = requireManager(auth);
    const p = normalisePlate(input.plate);
    if (!p.ok) throw invalid(`plate_${p.reason}`);
    const reason = z
      .string()
      .trim()
      .max(200)
      .optional()
      .safeParse(input.reason || undefined);
    if (!reason.success) throw invalid('reason_too_long');
    await this.db.withContext(toTenant(auth), async (tx) => {
      try {
        const e = await tx.blocklist_entry.create({
          data: {
            building_id: buildingId,
            plate_norm: p.plate,
            reason: reason.data ?? null,
            added_by: auth.userId,
          },
          select: { id: true },
        });
        await this.audit(tx, auth, 'blocklist.added', 'blocklist_entry', e.id, { plate: p.plate });
      } catch (e) {
        if (dbErrorCode(e) === '23505') throw conflict('already_blocked');
        throw e;
      }
    });
  }

  async removeFromBlocklist(auth: AuthContext, id: string): Promise<void> {
    requireManager(auth);
    if (!uuid.safeParse(id).success) throw notFound();
    await this.db.withContext(toTenant(auth), async (tx) => {
      const row = await tx.blocklist_entry.findFirst({
        where: { id },
        select: { plate_norm: true },
      });
      if (!row) throw notFound();
      await tx.blocklist_entry.deleteMany({ where: { id } });
      await this.audit(tx, auth, 'blocklist.removed', 'blocklist_entry', id, {
        plate: row.plate_norm,
      });
    });
  }

  // ------------------------------------------------------------ sync issues

  async listSyncIssues(auth: AuthContext) {
    requireManager(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.gate_sync_issue.findMany({
        where: { resolved_at: null },
        select: {
          id: true,
          kind: true,
          plate_norm: true,
          direction: true,
          occurred_at: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        take: 200,
      });
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        plate: r.plate_norm,
        direction: r.direction,
        occurredAt: r.occurred_at,
        createdAt: r.created_at,
      }));
    });
  }

  async resolveSyncIssue(auth: AuthContext, id: string): Promise<void> {
    requireManager(auth);
    if (!uuid.safeParse(id).success) throw notFound();
    const ok = await this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.$queryRaw<
        { ok: boolean }[]
      >`SELECT resolve_sync_issue(${id}::uuid) AS ok`;
      return rows[0]!.ok;
    });
    if (!ok) throw notFound();
  }

  // ------------------------------------------------------------ overview and log

  /** Live view for the building manager (PRD FR-23). */
  async overview(auth: AuthContext) {
    requireManager(auth);
    const since24 = new Date(this.now().getTime() - 24 * 3600_000);
    const overstayBefore = new Date(this.now().getTime() - OVERSTAY_HOURS * 3600_000);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const [b, bo, companies, occ, inside, flagged24, issues, waiting, recent, open] =
        await Promise.all([
          tx.building.findFirst({ select: { name: true, total_bays: true } }),
          tx.building_occupancy.findFirst({ select: { inside_total: true } }),
          tx.company.findMany({
            select: { id: true, name: true, bay_limit: true, status: true },
            orderBy: { name: 'asc' },
          }),
          tx.company_occupancy.findMany({ select: { company_id: true, inside_count: true } }),
          tx.vehicle_inside.findMany({
            select: {
              plate_norm: true,
              since: true,
              company_counted: true,
              company: { select: { name: true } },
            },
            orderBy: { since: 'asc' },
            take: 300,
          }),
          tx.gate_event.count({ where: { flagged: true, occurred_at: { gte: since24 } } }),
          tx.gate_sync_issue.count({ where: { resolved_at: null } }),
          tx.access_request.count({ where: { status: { in: ['PENDING', 'ESCALATED'] } } }),
          tx.gate_event.findMany({
            select: {
              id: true,
              plate_norm: true,
              direction: true,
              result: true,
              reason_code: true,
              flagged: true,
              occurred_at: true,
            },
            orderBy: [{ occurred_at: 'desc' }, { id: 'desc' }],
            take: 8,
          }),
          tx.access_request.findMany({
            where: { status: { in: ['PENDING', 'ESCALATED'] } },
            select: {
              id: true,
              plate_norm: true,
              created_at: true,
              company: { select: { name: true } },
            },
            orderBy: { created_at: 'asc' },
            take: 20,
          }),
        ]);
      return {
        building: {
          name: b?.name ?? '',
          totalBays: b?.total_bays ?? 0,
          inside: bo?.inside_total ?? 0,
        },
        companies: companies.map((c) => ({
          id: c.id,
          name: c.name,
          status: c.status,
          bayLimit: c.bay_limit,
          inside: occ.find((o) => o.company_id === c.id)?.inside_count ?? 0,
        })),
        inside: inside.map((v) => ({
          plate: v.plate_norm,
          since: v.since,
          company: v.company?.name ?? null,
          registered: v.company_counted,
          overstay: v.since < overstayBefore,
        })),
        flaggedLast24h: flagged24,
        openSyncIssues: issues,
        requestsWaiting: waiting,
        waiting: open.map((r) => ({
          id: r.id,
          plate: r.plate_norm,
          company: r.company.name,
          since: r.created_at,
        })),
        recent: recent.map((e) => ({
          id: e.id,
          plate: e.plate_norm,
          direction: e.direction,
          result: e.result,
          reason: e.reason_code,
          flagged: e.flagged,
          at: e.occurred_at,
        })),
      };
    });
  }

  /** One page of the gate log, newest first. A company admin sees only events that belong to their company (row level security). */
  async log(auth: AuthContext, filter: LogFilter = {}) {
    requireReader(auth);
    const cursor = decodeCursor(filter.cursor);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await this.query(tx, filter, cursor, LOG_PAGE + 1);
      const page = rows.slice(0, LOG_PAGE);
      const last = page.at(-1);
      // Which of these have a photo a manager can open. Nobody else is shown photos.
      const photos =
        auth.role === 'building_manager'
          ? await tx.plate_read.findMany({
              where: { gate_event_id: { in: page.map((r) => r.id) }, image_key: { not: null } },
              select: { gate_event_id: true },
            })
          : [];
      const withPhoto = new Set(photos.map((p) => p.gate_event_id));
      return {
        rows: page.map((r) => ({ ...r, photo: withPhoto.has(r.id) })),
        next: rows.length > LOG_PAGE && last ? encodeCursor(last.at, last.id) : null,
      };
    });
  }

  /** Whether an export of this filter would stop at the cap, so the screen can say it before the download. */
  async exportIsCut(auth: AuthContext, filter: LogFilter = {}): Promise<boolean> {
    requireReader(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const where = await this.where(tx, filter, null);
      // one row past the cap answers the question; the whole log is never counted
      const row = await tx.gate_event.findFirst({
        where,
        select: { id: true },
        orderBy: [{ occurred_at: 'desc' }, { id: 'desc' }],
        skip: EXPORT_MAX,
      });
      return row !== null;
    });
  }

  /** The same filter as a CSV file, capped, with spreadsheet formulas neutralised. The export is audited (PRD FR-32). */
  async exportLog(
    auth: AuthContext,
    filter: LogFilter = {},
  ): Promise<{ csv: string; truncated: boolean }> {
    const buildingId = requireReader(auth);
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await this.query(tx, { ...filter }, null, EXPORT_MAX + 1);
      const truncated = rows.length > EXPORT_MAX;
      const b = await tx.building.findFirst({ select: { timezone: true } });
      // The same clock as the screen and the date filter, with the offset written out.
      const when = (at: Date) => isoLocal(at, b?.timezone ?? 'Asia/Kolkata');
      const lines = [
        csvRow([
          'time',
          'direction',
          'plate',
          'company',
          'result',
          'reason',
          'flagged',
          'gate',
          'sent_later',
        ]),
      ];
      for (const r of rows.slice(0, EXPORT_MAX))
        lines.push(
          csvRow([
            when(r.at),
            r.direction,
            r.plate,
            r.company,
            r.result,
            r.reason,
            r.flagged,
            r.gate,
            r.sentLater,
          ]),
        );
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId,
        action: 'log.exported',
        subjectType: 'building',
        subjectId: buildingId,
        detail: { rows: Math.min(rows.length, EXPORT_MAX), truncated },
      });
      // Say so inside the file too, as a last row, so a spreadsheet user is not misled by a silent cut.
      if (truncated)
        lines.push(
          csvRow([
            `Stopped at ${EXPORT_MAX} rows. Events before ${when(rows[EXPORT_MAX - 1]!.at)} are missing. Narrow the dates or filters and export again.`,
          ]),
        );
      return { csv: lines.join('\r\n') + '\r\n', truncated };
    });
  }

  // ------------------------------------------------------------ internals

  private async where(tx: Tx, filter: LogFilter, cursor: { at: Date; id: string } | null) {
    const f: LogFilter = { ...filter };
    if (f.fromDay || f.toDay) {
      const b = await tx.building.findFirst({ select: { timezone: true } });
      const tz = b?.timezone ?? 'Asia/Kolkata';
      if (f.fromDay) f.from = zonedDayBound(f.fromDay, tz, 'start');
      if (f.toDay) f.to = zonedDayBound(f.toDay, tz, 'end');
    }
    return {
      ...(f.from || f.to
        ? { occurred_at: { ...(f.from && { gte: f.from }), ...(f.to && { lte: f.to }) } }
        : {}),
      ...(f.companyId ? { company_id: f.companyId } : {}),
      ...(f.result ? { result: f.result } : {}),
      ...(f.flaggedOnly ? { flagged: true } : {}),
      ...(f.plate ? { plate_norm: { contains: f.plate } } : {}),
      ...(cursor
        ? {
            OR: [
              { occurred_at: { lt: cursor.at } },
              { occurred_at: cursor.at, id: { lt: cursor.id } },
            ],
          }
        : {}),
    };
  }

  private async query(
    tx: Tx,
    filter: LogFilter,
    cursor: { at: Date; id: string } | null,
    take: number,
  ) {
    const rows = await tx.gate_event.findMany({
      where: await this.where(tx, filter, cursor),
      select: {
        id: true,
        plate_norm: true,
        direction: true,
        result: true,
        reason_code: true,
        flagged: true,
        occurred_at: true,
        created_at: true,
        company: { select: { name: true } },
        gate: { select: { name: true } },
      },
      orderBy: [{ occurred_at: 'desc' }, { id: 'desc' }],
      take,
    });
    return rows.map((r) => ({
      id: r.id,
      at: r.occurred_at,
      plate: r.plate_norm,
      direction: r.direction,
      result: r.result,
      reason: r.reason_code,
      flagged: r.flagged,
      company: r.company?.name ?? null,
      gate: r.gate.name,
      sentLater: laterText(r.occurred_at, r.created_at),
    }));
  }

  private audit(
    tx: Tx,
    auth: AuthContext,
    action: string,
    subjectType: string,
    subjectId: string,
    detail: Record<string, string | number | boolean | null>,
  ) {
    return appendAudit(tx, {
      actorKind: 'USER',
      actorId: auth.userId,
      buildingId: auth.buildingId,
      action,
      subjectType,
      subjectId,
      detail,
    });
  }
}

function encodeCursor(at: Date, id: string): string {
  return `${at.toISOString()}|${id}`;
}
function decodeCursor(c: string | undefined): { at: Date; id: string } | null {
  if (!c) return null;
  const [t, id] = c.split('|');
  const at = t ? new Date(t) : null;
  if (!at || Number.isNaN(at.getTime()) || !id || !uuid.safeParse(id).success) return null;
  return { at, id };
}
