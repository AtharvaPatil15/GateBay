import type { Db } from '@gatebay/db';
import { forbidden } from '@gatebay/shared';
import { toTenant, type AuthContext } from './auth/types';

/** Read-only lists for the people and devices page. Writes go through AuthService. */
export class DirectoryService {
  constructor(private readonly db: Db) {}

  async listPeople(auth: AuthContext) {
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    const buildingId = auth.buildingId;
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.membership.findMany({
        where: { building_id: buildingId },
        select: {
          role: true,
          company_id: true,
          company: { select: { name: true } },
          user: { select: { id: true, display_name: true, email: true, status: true } },
        },
        orderBy: [{ role: 'asc' }, { created_at: 'asc' }],
        take: 500,
      });
      return rows.map((m) => ({
        userId: m.user.id,
        name: m.user.display_name,
        email: m.user.email,
        status: m.user.status,
        role: m.role,
        companyId: m.company_id,
        company: m.company?.name ?? null,
      }));
    });
  }

  async listDevices(auth: AuthContext) {
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.guard_device.findMany({
        select: { id: true, label: true, revoked_at: true, created_at: true },
        orderBy: { created_at: 'desc' },
        take: 200,
      });
      return rows.map((d) => ({
        id: d.id,
        label: d.label,
        revokedAt: d.revoked_at,
        createdAt: d.created_at,
      }));
    });
  }

  /** Name and building shown in the page frame. */
  async me(auth: AuthContext): Promise<{ name: string; building: string; timeZone: string }> {
    return this.db.withContext(toTenant(auth), async (tx) => {
      const [u, b] = await Promise.all([
        tx.user.findFirst({ where: { id: auth.userId }, select: { display_name: true } }),
        auth.buildingId
          ? tx.building.findFirst({
              where: { id: auth.buildingId },
              select: { name: true, timezone: true },
            })
          : null,
      ]);
      return {
        name: u?.display_name ?? '',
        building: b?.name ?? '',
        timeZone: b?.timezone ?? 'Asia/Kolkata',
      };
    });
  }
}
