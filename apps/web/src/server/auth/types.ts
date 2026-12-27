import type { TenantContext } from '@gatebay/db';

export type Role = 'platform_admin' | 'building_manager' | 'company_admin' | 'guard';

/** Who is calling, proven by a valid session. Built only by AuthService.authenticate. */
export interface AuthContext {
  userId: string;
  sessionId: string;
  deviceId: string | null;
  buildingId: string | null;
  companyId: string | null;
  role: Role;
  csrf: string;
  /** A one-time code was verified for this session. */
  mfaPassed: boolean;
  /** The session belongs to a demo sandbox (never true for a real account). */
  sandbox?: boolean;
  /** Device sessions only: the public key every gate call must be signed for (known issue 17). */
  proofKey?: string | null;
}

/** The part of a caller that decides what the database shows. */
export type Caller = Pick<AuthContext, 'userId' | 'buildingId' | 'companyId' | 'deviceId' | 'role'>;

export const toTenant = (a: Caller): TenantContext => ({
  userId: a.userId,
  ...(a.buildingId ? { buildingId: a.buildingId } : {}),
  ...(a.companyId ? { companyId: a.companyId } : {}),
  role: a.role,
});
