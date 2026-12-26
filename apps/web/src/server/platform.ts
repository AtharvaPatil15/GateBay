import {
  dbErrorCode,
  platformBuildings,
  platformCreateBuilding,
  platformInviteManager,
  type Db,
  type ManagerInvite,
  type PlatformBuilding,
} from '@gatebay/db';
import { conflict, forbidden, hashToken, invalid, newToken, notFound } from '@gatebay/shared';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';

const INVITE_DAYS = 7;
const text = (max: number) => z.string().trim().min(1).max(max);
// The limits of the columns these go into.
const managerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  managerName: text(80),
});
const buildingSchema = managerSchema.extend({
  organisation: text(120),
  building: text(120),
  gate: text(60),
});

/**
 * What a platform admin can do: see which real buildings exist, create one, and invite its managers. The database
 * checks the caller again and writes the audit row in the same step. Nothing here reads inside a building.
 */
export class PlatformService {
  constructor(
    private readonly db: Db,
    private readonly appUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private check(auth: AuthContext): void {
    if (auth.role !== 'platform_admin' || auth.sandbox) throw forbidden();
    if (!auth.mfaPassed) throw forbidden('mfa_required');
  }

  async overview(auth: AuthContext): Promise<{ buildings: PlatformBuilding[]; sandboxes: number }> {
    this.check(auth);
    const [buildings, sandboxes] = await Promise.all([
      this.db.withContext(toTenant(auth), platformBuildings).catch(refused),
      this.db.demo.count(),
    ]);
    return { buildings, sandboxes };
  }

  /** Returns the manager's link. It is shown once and cannot be read again; only its hash is stored. */
  async createBuilding(
    auth: AuthContext,
    input: z.input<typeof buildingSchema>,
  ): Promise<{ link: string }> {
    this.check(auth);
    const v = parse(buildingSchema, input);
    const { link, invite } = this.invitation(v);
    await this.db
      .withContext(toTenant(auth), (tx) => platformCreateBuilding(tx, v, invite))
      .catch(refused);
    return { link };
  }

  async inviteManager(
    auth: AuthContext,
    buildingId: string,
    input: z.input<typeof managerSchema>,
  ): Promise<{ link: string }> {
    this.check(auth);
    if (!z.string().uuid().safeParse(buildingId).success) throw notFound();
    const { link, invite } = this.invitation(parse(managerSchema, input));
    const id = await this.db
      .withContext(toTenant(auth), (tx) => platformInviteManager(tx, buildingId, invite))
      .catch(refused);
    if (!id) throw notFound();
    return { link };
  }

  private invitation(m: z.output<typeof managerSchema>): { link: string; invite: ManagerInvite } {
    const token = newToken();
    return {
      link: `${this.appUrl.replace(/\/$/, '')}/accept?token=${token}`,
      invite: {
        email: m.email,
        displayName: m.managerName,
        tokenHash: hashToken(token),
        expiresAt: new Date(this.now().getTime() + INVITE_DAYS * 86_400_000),
      },
    };
  }
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw invalid('invalid_building', [String(r.error.issues[0]?.path[0] ?? '')]);
  return r.data;
}

function refused(e: unknown): never {
  const code = dbErrorCode(e);
  if (code === '23505') throw conflict('email_unavailable');
  if (code === '42501') throw forbidden();
  throw e;
}
