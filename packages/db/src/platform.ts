import pg from 'pg';
import type { Tx } from './index';

/** The platform admin's calls. Each is one definer function that checks the caller and writes its own audit row. */

export interface PlatformBuilding {
  id: string;
  organisation: string;
  name: string;
  createdAt: Date;
  managers: { name: string; email: string; status: 'INVITED' | 'ACTIVE' | 'DISABLED' }[];
  lastActivity: Date | null;
}

export interface ManagerInvite {
  email: string;
  displayName: string;
  tokenHash: string;
  expiresAt: Date;
}

/** Real buildings only. Sandboxes are never listed. */
export async function platformBuildings(tx: Tx): Promise<PlatformBuilding[]> {
  const rows = await tx.$queryRaw<
    {
      building_id: string;
      organisation_name: string;
      building_name: string;
      created_at: Date;
      managers: PlatformBuilding['managers'];
      last_activity: Date | null;
    }[]
  >`SELECT * FROM platform_buildings()`;
  return rows.map((r) => ({
    id: r.building_id,
    organisation: r.organisation_name,
    name: r.building_name,
    createdAt: r.created_at,
    managers: r.managers,
    lastActivity: r.last_activity,
  }));
}

export async function platformCreateBuilding(
  tx: Tx,
  b: { organisation: string; building: string; gate: string },
  m: ManagerInvite,
): Promise<string> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT platform_building_create(${b.organisation}, ${b.building}, ${b.gate}, ${m.email}, ${m.displayName},
                                    ${m.tokenHash}, ${m.expiresAt}::timestamptz) AS id`;
  return rows[0]!.id;
}

/** Null when there is no such real building. */
export async function platformInviteManager(
  tx: Tx,
  buildingId: string,
  m: ManagerInvite,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string | null }[]>`
    SELECT platform_manager_invite(${buildingId}::uuid, ${m.email}, ${m.displayName}, ${m.tokenHash},
                                   ${m.expiresAt}::timestamptz) AS id`;
  return rows[0]?.id ?? null;
}

/**
 * Creates an invited platform admin with the migration role (never the web role). Used by `npm run admin:create`.
 * Somebody it was run for before, who never used the link, gets the new one. False for any other existing account.
 */
export async function createPlatformAdmin(url: string, a: ManagerInvite): Promise<boolean> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const r = await client.query('SELECT platform_admin_create($1, $2, $3, $4) AS id', [
      a.email,
      a.displayName,
      a.tokenHash,
      a.expiresAt,
    ]);
    return r.rows[0]?.id != null;
  } finally {
    await client.end();
  }
}
