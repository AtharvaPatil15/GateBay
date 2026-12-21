import pg from 'pg';
import type { TestWorld } from '@gatebay/seed';

/**
 * Writes a generated world into an empty development database, using the superuser connection that only
 * development tooling holds. It is never imported by the web app (not exported from index.ts).
 * It refuses to run if any building already exists, so it can never mix into real or earlier data.
 */
export async function seedIfEmpty(
  adminUrl: string,
  world: TestWorld,
  secrets: { passwordHashes: Record<string, string>; deviceKeyHmac: string; deviceLabel: string },
): Promise<boolean> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const c = await pool.connect();
  try {
    const { rows } = await c.query('SELECT count(*)::int AS n FROM building');
    if (rows[0].n > 0) return false;
    await c.query('BEGIN');
    await c.query('INSERT INTO organisation (id, name) VALUES ($1,$2)', [
      world.organisation.id,
      world.organisation.name,
    ]);
    await c.query(
      'INSERT INTO building (id, organisation_id, name, total_bays) VALUES ($1,$2,$3,$4)',
      [world.building.id, world.organisation.id, world.building.name, world.building.totalBays],
    );
    for (const g of world.gates)
      await c.query('INSERT INTO gate (id, building_id, name) VALUES ($1,$2,$3)', [
        g.id,
        world.building.id,
        g.name,
      ]);
    for (const co of world.companies) {
      await c.query(
        'INSERT INTO company (id, building_id, name, bay_limit, status) VALUES ($1,$2,$3,$4,$5)',
        [co.id, world.building.id, co.name, co.bayLimit, co.status],
      );
    }
    for (const u of world.users) {
      const hash = secrets.passwordHashes[u.email];
      if (!hash) throw new Error(`no password hash for ${u.email}`);
      await c.query(
        `INSERT INTO "user" (id, email, phone_e164, display_name, password_hash, status, mfa_enabled)
         VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6)`,
        [u.id, u.email, u.phone, u.displayName, hash, u.role !== 'guard'],
      );
      await c.query(
        'INSERT INTO membership (user_id, building_id, company_id, role) VALUES ($1,$2,$3,$4)',
        [u.id, world.building.id, u.companyId, u.role],
      );
    }
    for (const v of world.vehicles) {
      await c.query(
        `INSERT INTO vehicle (id, building_id, company_id, plate_norm, owner_name, vehicle_type, active, valid_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          v.id,
          world.building.id,
          v.companyId,
          v.plate,
          v.ownerName,
          v.vehicleType,
          v.active,
          v.validUntil,
        ],
      );
    }
    await c.query('INSERT INTO guard_device (building_id, label, key_hmac) VALUES ($1,$2,$3)', [
      world.building.id,
      secrets.deviceLabel,
      secrets.deviceKeyHmac,
    ]);
    await c.query('COMMIT');
    return true;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}
