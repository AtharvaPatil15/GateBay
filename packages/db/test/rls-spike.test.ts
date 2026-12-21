import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/index';

// Needs the local database: npm run db:up && npm run db:migrate
const url = process.env.DATABASE_URL_APP;
if (!url) throw new Error('DATABASE_URL_APP is not set. Copy .env.example to .env.');

const buildingA = randomUUID();
const buildingB = randomUUID();
// A tiny pool on purpose: it forces connections to be reused between contexts,
// which is exactly where a session-level setting would leak.
const db = createDb(url, { poolMax: 2 });

describe('RLS context spike (ADR-003, ADR-004)', () => {
  beforeAll(async () => {
    await db.forContext({ buildingId: buildingA }).spikeItem.createMany({
      data: [
        { buildingId: buildingA, label: 'a1' },
        { buildingId: buildingA, label: 'a2' },
      ],
    });
    await db
      .forContext({ buildingId: buildingB })
      .spikeItem.create({ data: { buildingId: buildingB, label: 'b1' } });
  });

  afterAll(async () => {
    await db.forContext({ buildingId: buildingA }).spikeItem.deleteMany({});
    await db.forContext({ buildingId: buildingB }).spikeItem.deleteMany({});
    await db.disconnect();
  });

  it('returns zero rows when the context is unset', async () => {
    expect(await db.forContext({}).spikeItem.findMany()).toEqual([]);
  });

  it('returns zero rows when the context is an empty string', async () => {
    expect(await db.forContext({ buildingId: '' }).spikeItem.findMany()).toEqual([]);
  });

  it('shows each building only its own rows', async () => {
    const a = await db.forContext({ buildingId: buildingA }).spikeItem.findMany();
    const b = await db.forContext({ buildingId: buildingB }).spikeItem.findMany();
    expect(a.map((r) => r.label).sort()).toEqual(['a1', 'a2']);
    expect(b.map((r) => r.label)).toEqual(['b1']);
  });

  it('rejects writing a row that belongs to another building', async () => {
    await expect(
      db
        .forContext({ buildingId: buildingB })
        .spikeItem.create({ data: { buildingId: buildingA, label: 'smuggled' } }),
    ).rejects.toThrow();
  });

  it('cannot update or delete another building rows (they are invisible)', async () => {
    const upd = await db
      .forContext({ buildingId: buildingB })
      .spikeItem.updateMany({ where: { buildingId: buildingA }, data: { label: 'hacked' } });
    const del = await db
      .forContext({ buildingId: buildingB })
      .spikeItem.deleteMany({ where: { buildingId: buildingA } });
    expect(upd.count).toBe(0);
    expect(del.count).toBe(0);
  });

  it('does not leak context between calls on a shared pool', async () => {
    // Interleave contexts many times over a pool of 2 connections.
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const ctx =
          i % 3 === 0 ? { buildingId: buildingA } : i % 3 === 1 ? { buildingId: buildingB } : {};
        return db
          .forContext(ctx)
          .spikeItem.findMany()
          .then((rows) => ({ i, rows: rows.length }));
      }),
    );
    for (const { i, rows } of results) {
      const expected = i % 3 === 0 ? 2 : i % 3 === 1 ? 1 : 0;
      expect(rows, `call ${i}`).toBe(expected);
    }
  });

  it('runs as a role that cannot bypass RLS and does not own the table', async () => {
    const ctx = db.forContext({});
    const [role] = await ctx.$queryRaw<{ super: boolean; bypass: boolean; owner: string }[]>`
      SELECT r.rolsuper AS super, r.rolbypassrls AS bypass,
             (SELECT tableowner FROM pg_tables WHERE tablename = 'spike_item') AS owner
      FROM pg_roles r WHERE r.rolname = current_user`;
    expect(role?.super).toBe(false);
    expect(role?.bypass).toBe(false);
    expect(role?.owner).not.toBe('app_rw');
  });
});
