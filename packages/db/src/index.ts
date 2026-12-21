import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../db/generated/client';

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

export interface Db {
  /** A client whose every operation runs with the given context. There is no way to get a client without one. */
  forContext(ctx: TenantContext): ReturnType<typeof extend>;
  disconnect(): Promise<void>;
}

function extend(base: PrismaClient, ctx: TenantContext) {
  // set_config(name, value, is_local = true) scopes the setting to the transaction, which is
  // what makes this safe behind a connection pool. Values are bound parameters, never string-built.
  const setContext = () =>
    base.$executeRaw`SELECT
      set_config('app.user_id', ${ctx.userId ?? ''}, true),
      set_config('app.building_id', ${ctx.buildingId ?? ''}, true),
      set_config('app.company_id', ${ctx.companyId ?? ''}, true),
      set_config('app.role', ${ctx.role ?? ''}, true)`;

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

/** Create the database handle. Only this module ever constructs the Prisma client (lint-enforced). */
export function createDb(connectionString: string, opts: { poolMax?: number } = {}): Db {
  const adapter = new PrismaPg({ connectionString, max: opts.poolMax ?? 10 });
  const base = new PrismaClient({ adapter });
  return {
    forContext: (ctx) => extend(base, ctx),
    disconnect: () => base.$disconnect(),
  };
}
