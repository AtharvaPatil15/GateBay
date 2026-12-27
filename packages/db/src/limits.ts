import { createHmac } from 'node:crypto';
import type { PrismaClient } from '../../../db/generated/client';
import type { Db } from './index';

/** At most `max` attempts per key in `seconds`, counted from the first one. The name keeps the keys of two limits apart. */
export interface Limit {
  name: string;
  max: number;
  seconds: number;
}
export type LimitUse = readonly [limit: Limit, key: string];

/**
 * The counters behind every limit. They live in the database (migration 20270107000000), so all web processes share
 * them and a restart keeps them. Only a keyed hash of each key is stored.
 */
export interface LimitsApi {
  /**
   * Counts one attempt on every key given, or on none when one of them is at its limit, and says whether it may go on.
   * Call it before the work, so parallel attempts cannot all pass. One round trip. A database error is thrown, never
   * read as "allowed": no counting, no attempt.
   */
  take(...uses: LimitUse[]): Promise<boolean>;
  /** Gives back an attempt that turned out to be a good one. Never fails: at worst the attempt stays counted. */
  refund(...uses: LimitUse[]): Promise<void>;
  /** Forgets everything counted on these keys. Never fails, like `refund`. */
  clear(...uses: LimitUse[]): Promise<void>;
}

export function limitsApi(db: PrismaClient, secret: string | undefined): LimitsApi {
  const hashes = (uses: LimitUse[]): string[] => {
    if (!secret) throw new Error('createDb needs limitSecret before a limit can be used');
    return uses.map(([l, key]) =>
      createHmac('sha256', secret).update(`limit:${l.name}:${key}`).digest('hex'),
    );
  };
  return {
    async take(...uses) {
      if (uses.length === 0) return true;
      const max = uses.map(([l]) => l.max);
      const seconds = uses.map(([l]) => l.seconds);
      const rows = await db.$queryRaw<{ ok: boolean }[]>`
        SELECT rate_limit_take(${hashes(uses)}::text[], ${max}::int[], ${seconds}::int[]) AS ok`;
      return rows[0]?.ok === true;
    },
    async refund(...uses) {
      if (uses.length === 0) return;
      const keys = hashes(uses);
      await db.$executeRaw`SELECT rate_limit_refund(${keys}::text[])`.catch(() => undefined);
    },
    async clear(...uses) {
      if (uses.length === 0) return;
      const keys = hashes(uses);
      await db.$executeRaw`SELECT rate_limit_clear(${keys}::text[])`.catch(() => undefined);
    },
  };
}

/**
 * Removes the counters whose window has ended. They count for nothing already, so this only keeps the table small. No
 * audit row: a counter names nobody and belongs to no building.
 */
export async function sweepLimits(db: Db): Promise<{ counters: number }> {
  const rows = await db.withContext(
    { role: 'worker' },
    (tx) => tx.$queryRaw<{ n: number }[]>`SELECT rate_limit_sweep() AS n`,
  );
  return { counters: rows[0]?.n ?? 0 };
}
