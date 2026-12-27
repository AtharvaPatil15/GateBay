import {
  queueRequestMessages,
  type Db,
  type Limit,
  type LimitUse,
  type Recipient,
  type Tx,
} from '@gatebay/db';
import {
  AppError,
  conflict,
  forbidden,
  hashToken,
  invalid,
  newToken,
  normalisePlate,
  notFound,
} from '@gatebay/shared';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';
import { limitAddress } from './network';

const uuid = z.string().uuid();

export type RequestStatus =
  'PENDING' | 'ESCALATED' | 'APPROVED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED' | 'REVOKED';

export interface RequestView {
  id: string;
  plate: string;
  company: string;
  purpose: string | null;
  status: RequestStatus;
  createdAt: Date;
  deadlineAt: Date;
  hardDeadlineAt: Date;
  admitUntil: Date | null;
  decidedAt: Date | null;
  used: boolean;
}

interface Row {
  out_status: string;
  out_id: string | null;
  out_deadline: Date | null;
  out_hard_deadline: Date | null;
}

const OPEN: RequestStatus[] = ['PENDING', 'ESCALATED'];

/** New requests per tablet or person: far above a busy gate, far below a script (known issue 33). */
const CREATES: Limit = { name: 'request-create', max: 60, seconds: 60 };
/** Approval-link lookups and answers that miss, per client address: 30 an hour (doc 05, known issue 53). */
const LINK_MISSES: Limit = { name: 'link-miss', max: 30, seconds: 3600 };

/**
 * Access requests (FR-14 to FR-18): a guard asks the visited company, the company's admins answer, the building
 * manager can answer at any time. Every change is a database function with one conditional update; this class adds
 * the people to notify, the message queue and the shape of the answers.
 */
export class RequestService {
  constructor(
    private readonly db: Db,
    private readonly appUrl: string,
  ) {}

  async create(
    auth: AuthContext,
    input: { plate: string; companyId: string; purpose?: string },
  ): Promise<{
    id: string;
    status: 'created' | 'duplicate';
    deadlineAt: Date;
    hardDeadlineAt: Date;
  }> {
    if (!auth.buildingId || (auth.role !== 'guard' && auth.role !== 'building_manager'))
      throw forbidden();
    const p = normalisePlate(input.plate);
    if (!p.ok) throw invalid(`plate_${p.reason}`);
    if (!uuid.safeParse(input.companyId).success) throw invalid('invalid_company');
    const purpose = (input.purpose ?? '').trim();
    if (purpose.length > 80) throw invalid('purpose_too_long');
    if (!(await this.db.limits.take([CREATES, auth.deviceId ?? auth.userId])))
      throw new AppError('too_many_requests', 429);
    try {
      return await this.createOnce(auth, input, p.plate, purpose);
    } catch (e) {
      // Two guards asking for the same plate and company at the same instant: the open-request unique index lets one
      // through and stops the other. The loser is not an error, it is a duplicate of the winner's request.
      if (
        !/23505|access_request_open_key|duplicate key/i.test(
          `${e}${JSON.stringify((e as { meta?: unknown })?.meta ?? '')}`,
        )
      )
        throw e;
      const open = await this.db.withContext(toTenant(auth), (tx) =>
        tx.access_request.findFirst({
          where: {
            company_id: input.companyId,
            plate_norm: p.plate,
            status: { in: ['PENDING', 'ESCALATED'] },
          },
          select: { id: true, deadline_at: true, hard_deadline_at: true },
        }),
      );
      if (!open) throw e;
      return {
        id: open.id,
        status: 'duplicate' as const,
        deadlineAt: open.deadline_at,
        hardDeadlineAt: open.hard_deadline_at,
      };
    }
  }

  private async createOnce(
    auth: AuthContext,
    input: { companyId: string },
    plate: string,
    purpose: string,
  ): Promise<{
    id: string;
    status: 'created' | 'duplicate';
    deadlineAt: Date;
    hardDeadlineAt: Date;
  }> {
    if (!auth.buildingId) throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const people = await tx.$queryRaw<
        { user_id: string }[]
      >`SELECT user_id FROM request_recipients(${input.companyId}::uuid)`;
      const tokens = people.map((u) => ({ u, token: newToken() }));
      const rows = await tx.$queryRaw<Row[]>`
        SELECT * FROM request_create(${plate}, ${input.companyId}::uuid, ${purpose},
          ${JSON.stringify(tokens.map((t) => ({ user_id: t.u.user_id, token_hash: hashToken(t.token) })))}::jsonb)`;
      const r = rows[0]!;
      if (r.out_status === 'invalid') throw invalid('invalid_request');
      if (r.out_status === 'company_unavailable') throw invalid('company_unavailable');
      if (r.out_status === 'blocklisted') throw conflict('blocklisted');
      if (r.out_status === 'already_inside') throw conflict('already_inside');
      const base = {
        id: r.out_id!,
        deadlineAt: r.out_deadline!,
        hardDeadlineAt: r.out_hard_deadline!,
      };
      if (r.out_status === 'duplicate') return { ...base, status: 'duplicate' as const };

      const [company, building] = await Promise.all([
        tx.company.findFirst({ where: { id: input.companyId }, select: { name: true } }),
        tx.building.findFirst({ select: { name: true } }),
      ]);
      const recipients: Recipient[] = tokens.map(({ u, token }) => ({
        userId: u.user_id,
        token,
      }));
      await queueRequestMessages(tx, {
        requestId: base.id,
        plate: plate,
        company: company?.name ?? '',
        building: building?.name ?? '',
        purpose: purpose || null,
        appUrl: this.appUrl,
        kind: 'new',
        recipients,
      });
      return { ...base, status: 'created' as const };
    });
  }

  /** One request, as the guard polls it. Row-level security limits it to the caller's building and, for a company admin, company. */
  async get(auth: AuthContext, id: string): Promise<RequestView> {
    if (!uuid.safeParse(id).success) throw notFound();
    const rows = await this.select(auth, { id });
    if (!rows[0]) throw notFound();
    return rows[0];
  }

  /** Open requests first, then the most recent answered ones. */
  async list(auth: AuthContext, opts: { openOnly?: boolean } = {}): Promise<RequestView[]> {
    if (!auth.buildingId || auth.role === 'guard') throw forbidden();
    return this.select(auth, opts.openOnly ? { status: { in: OPEN } } : {});
  }

  private select(auth: AuthContext, where: object): Promise<RequestView[]> {
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.access_request.findMany({
        where,
        select: {
          id: true,
          plate_norm: true,
          purpose: true,
          status: true,
          created_at: true,
          deadline_at: true,
          hard_deadline_at: true,
          admit_until: true,
          decided_at: true,
          consumed_at: true,
          company: { select: { name: true } },
        },
        orderBy: { created_at: 'desc' },
        take: 100,
      });
      const view = rows.map((r): RequestView => ({
        id: r.id,
        plate: r.plate_norm,
        company: r.company.name,
        purpose: r.purpose,
        status: r.status,
        createdAt: r.created_at,
        deadlineAt: r.deadline_at,
        hardDeadlineAt: r.hard_deadline_at,
        admitUntil: r.admit_until,
        decidedAt: r.decided_at,
        used: r.consumed_at !== null,
      }));
      return view.sort(
        (a, b) =>
          Number(!OPEN.includes(a.status)) - Number(!OPEN.includes(b.status)) ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
    });
  }

  /** A company admin or the manager answers from the console. */
  async decide(auth: AuthContext, id: string, approve: boolean): Promise<'approved' | 'declined'> {
    if (!uuid.safeParse(id).success) throw notFound();
    if (!auth.buildingId || (auth.role !== 'company_admin' && auth.role !== 'building_manager'))
      throw forbidden();
    const r = await this.db.withContext(toTenant(auth), (tx) => this.call(tx, id, approve, null));
    return this.outcome(r);
  }

  /** The answer from an emailed or texted link. The token is checked and used up inside the database function. */
  async decideWithToken(
    token: string,
    approve: boolean,
    ip?: string,
  ): Promise<'approved' | 'declined'> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw notFound();
    // Counted before the lookup, so parallel guesses cannot all pass; a link that exists gives the attempt back.
    const miss: LimitUse[] = ip ? [[LINK_MISSES, limitAddress(ip)]] : [];
    if (!(await this.db.limits.take(...miss))) throw new AppError('too_many_attempts', 429);
    const r = await this.db.anonymous.decideWithToken(hashToken(token), approve);
    if (r.status !== 'not_found') await this.db.limits.refund(...miss);
    return this.outcome({ out_status: r.status, out_current: r.current });
  }

  private async call(tx: Tx, id: string | null, approve: boolean, tokenHash: string | null) {
    const rows = await tx.$queryRaw<{ out_status: string; out_current: string | null }[]>`
      SELECT * FROM request_decide(${id}::uuid, ${approve}, ${tokenHash})`;
    return rows[0]!;
  }

  private outcome(r: { out_status: string; out_current: string | null }): 'approved' | 'declined' {
    switch (r.out_status) {
      case 'approved':
      case 'declined':
        return r.out_status;
      case 'closed':
        throw conflict('request_closed', r.out_current ?? undefined);
      case 'token_expired':
        throw conflict('token_expired');
      case 'forbidden':
        throw forbidden();
      default:
        throw notFound();
    }
  }

  /** What a link shows. Reads only. */
  async linkPage(token: string, ip?: string) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    // Past the limit a lookup answers as if the link did not exist, so the limit tells a guesser nothing.
    const miss: LimitUse[] = ip ? [[LINK_MISSES, limitAddress(ip)]] : [];
    if (!(await this.db.limits.take(...miss))) return null;
    const page = await this.db.anonymous.approvalPage(hashToken(token));
    if (page) await this.db.limits.refund(...miss);
    return page;
  }

  async cancel(auth: AuthContext, id: string): Promise<boolean> {
    if (!uuid.safeParse(id).success) throw notFound();
    if (!auth.buildingId || (auth.role !== 'guard' && auth.role !== 'building_manager'))
      throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const r = await tx.$queryRaw<{ ok: boolean }[]>`SELECT request_cancel(${id}::uuid) AS ok`;
      return r[0]!.ok;
    });
  }

  async revoke(auth: AuthContext, id: string): Promise<boolean> {
    if (!uuid.safeParse(id).success) throw notFound();
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const r = await tx.$queryRaw<{ ok: boolean }[]>`SELECT request_revoke(${id}::uuid) AS ok`;
      return r[0]!.ok;
    });
  }

  // ------------------------------------------------------------ messages about a request (FR-30)

  /** How many messages failed, for each request that has any. */
  async failedMessages(auth: AuthContext): Promise<Map<string, number>> {
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    const rows = await this.db.withContext(toTenant(auth), (tx) =>
      tx.notification.groupBy({
        by: ['access_request_id'],
        where: { status: 'FAILED', access_request_id: { not: null } },
        _count: { _all: true },
      }),
    );
    return new Map(rows.map((r) => [r.access_request_id!, r._count._all]));
  }

  /** Every message about one request: who, how, and what became of it. Never the text: it holds a working link. */
  async messages(auth: AuthContext, requestId: string) {
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    if (!uuid.safeParse(requestId).success) throw notFound();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const request = await tx.access_request.findFirst({
        where: { id: requestId },
        select: { plate_norm: true },
      });
      if (!request) throw notFound();
      const rows = await tx.notification.findMany({
        where: { access_request_id: requestId },
        select: {
          id: true,
          channel: true,
          status: true,
          created_at: true,
          send_after: true,
          sent_at: true,
          closed_at: true,
          user: { select: { display_name: true } },
        },
        orderBy: [{ created_at: 'asc' }, { channel: 'asc' }],
        take: 100,
      });
      return {
        plate: request.plate_norm,
        rows: rows.map((n) => ({
          id: n.id,
          channel: n.channel,
          status: n.status,
          to: n.user?.display_name ?? null,
          // when it ended or went out; for one that is waiting, when it is due
          at: n.closed_at ?? n.sent_at ?? n.send_after,
        })),
      };
    });
  }

  // ------------------------------------------------------------ inbox

  async inbox(auth: AuthContext) {
    if (!auth.buildingId) throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.notification.findMany({
        where: { channel: 'INBOX', user_id: auth.userId },
        select: {
          id: true,
          body_rendered: true,
          created_at: true,
          read_at: true,
          access_request_id: true,
        },
        orderBy: { created_at: 'desc' },
        take: 50,
      });
      return rows.map((n) => {
        const [subject = '', ...rest] = (n.body_rendered ?? '').split('\n\n');
        return {
          id: n.id,
          subject,
          text: rest.join('\n\n'),
          at: n.created_at,
          read: n.read_at !== null,
          requestId: n.access_request_id,
        };
      });
    });
  }

  async markRead(auth: AuthContext, id: string): Promise<void> {
    if (!uuid.safeParse(id).success) throw notFound();
    if (!auth.buildingId) throw forbidden();
    await this.db.withContext(toTenant(auth), (tx) =>
      tx.notification.updateMany({
        where: { id, user_id: auth.userId, read_at: null },
        data: { read_at: new Date() },
      }),
    );
  }

  async unreadCount(auth: AuthContext): Promise<number> {
    if (!auth.buildingId) return 0;
    return this.db.withContext(toTenant(auth), (tx) =>
      tx.notification.count({ where: { channel: 'INBOX', user_id: auth.userId, read_at: null } }),
    );
  }
}
