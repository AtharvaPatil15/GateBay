import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../../../db/generated/client';
import { anonymousApi, type AnonymousApi } from './anonymous';
import { demoApi, type DemoApi } from './demo';
import { limitsApi, type LimitsApi } from './limits';

/**
 * Tenant context for one database call (doc 03 section 3.2).
 * Every field is optional on purpose: anything left unset becomes an empty string,
 * and the RLS policies treat an empty or missing setting as "match no rows".
 */
export interface TenantContext {
  userId?: string;
  buildingId?: string;
  companyId?: string;
  role?: string;
}

/** A transaction whose first statement set the tenant context. Only handed out by withContext. */
export type Tx = Prisma.TransactionClient;

export interface Db {
  /** A client whose every operation runs with the given context. There is no way to get a client without one. */
  forContext(ctx: TenantContext): ReturnType<typeof extend>;
  /** Several steps in one transaction, all under one context. Use when a change and its audit row must go together. */
  withContext<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** The few lookups that must run before any context exists (login, cookie, token links). Definer functions only. */
  anonymous: AnonymousApi;
  /** Demo sandboxes: create, who-is-who in my sandbox, outbox. Definer functions only. */
  demo: DemoApi;
  /** Counted limits (sign-in, codes, photos and so on), shared by every web process. Definer functions only. */
  limits: LimitsApi;
  /** Worker heartbeat, for the health page. */
  worker: { lastBeat(): Promise<Date | null>; beat(): Promise<void> };
  disconnect(): Promise<void>;
}

export { Prisma };
export type {
  AnonymousApi,
  LoginRow,
  SessionRow,
  DeviceRow,
  RevokedEvent,
  ApprovalTokenRow,
  ApprovalPage,
  PassPage,
  DecisionOutcome,
  OtpOutcome,
} from './anonymous';
export {
  appendAudit,
  changeMembership,
  inviteUser,
  openCodeStep,
  openSession,
  registerSessionKey,
  revokeDevice,
  setUserStatus,
  dbErrorCode,
  dbErrorConstraint,
  type AuditEntry,
} from './context-calls';

// set_config(name, value, is_local = true) scopes the setting to the transaction, which is
// what makes this safe behind a connection pool. Values are bound parameters, never string-built.
const setContextSql = (client: PrismaClient | Tx, ctx: TenantContext) =>
  client.$executeRaw`SELECT
      set_config('app.user_id', ${ctx.userId ?? ''}, true),
      set_config('app.building_id', ${ctx.buildingId ?? ''}, true),
      set_config('app.company_id', ${ctx.companyId ?? ''}, true),
      set_config('app.role', ${ctx.role ?? ''}, true)`;

function extend(base: PrismaClient, ctx: TenantContext) {
  const setContext = () => setContextSql(base, ctx);

  return base.$extends({
    name: 'tenant-context',
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await base.$transaction([setContext(), query(args)]);
          return result;
        },
      },
    },
  });
}

/**
 * Create the database handle. Only this module ever constructs the Prisma client (lint-enforced). `limitSecret` keys the
 * hashes `limits` stores; only the web app needs it.
 */
export function createDb(
  connectionString: string,
  opts: { poolMax?: number; limitSecret?: string } = {},
): Db {
  const adapter = new PrismaPg({
    connectionString,
    max: opts.poolMax ?? 10,
    // The adapter reads and writes times as UTC, so a server or role with another default would shift every one.
    options: '-c timezone=UTC',
  });
  const base = new PrismaClient({ adapter });
  return {
    forContext: (ctx) => extend(base, ctx),
    withContext: (ctx, fn) =>
      base.$transaction(async (tx) => {
        await setContextSql(tx, ctx);
        return fn(tx);
      }),
    anonymous: anonymousApi(base),
    demo: demoApi(base),
    limits: limitsApi(base, opts.limitSecret),
    worker: {
      async lastBeat() {
        const r = await base.$queryRaw<
          { beat_at: Date }[]
        >`SELECT beat_at FROM worker_heartbeat WHERE id = 1`;
        return r[0]?.beat_at ?? null;
      },
      async beat() {
        await base.$executeRaw`UPDATE worker_heartbeat SET beat_at = now() WHERE id = 1`;
      },
    },
    disconnect: () => base.$disconnect(),
  };
}

export {
  platformBuildings,
  platformCreateBuilding,
  platformInviteManager,
  type ManagerInvite,
  type PlatformBuilding,
} from './platform';
export { autoCloseStale, recomputeOccupancy, retentionImages } from './worker-jobs';
export {
  RETENTION,
  retentionApprovalTokens,
  retentionAudit,
  retentionEvents,
  retentionImports,
  retentionNotifications,
  retentionRequests,
  retentionSignIn,
  retentionSyncIssues,
  retentionVehicles,
  retentionVisitors,
} from './retention';
export { sweepLimits, type Limit, type LimitUse, type LimitsApi } from './limits';
export { EncryptedFileStore, imageKey, type ImageStore } from './storage';
export {
  clearClosedMessages,
  dispatchDue,
  escalateAndExpire,
  fakeTransport,
  queuePassMessage,
  queueRequestMessages,
  type Recipient,
  type Transport,
} from './notify';
export {
  expireSandboxes,
  type DemoApi,
  type DemoCaps,
  type DemoTarget,
  type OutboxRow,
} from './demo';
