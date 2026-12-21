import type { PrismaClient } from '../../../db/generated/client';

/**
 * Lookups that must run before a tenant context exists. Each one calls a SECURITY DEFINER function
 * (doc 03 section 3.3) that returns only the columns listed here. Nothing else runs without a context.
 */
export interface SessionRow {
  sessionId: string;
  userId: string;
  deviceId: string | null;
  activeBuildingId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  userStatus: 'INVITED' | 'ACTIVE' | 'DISABLED';
  role: 'platform_admin' | 'building_manager' | 'company_admin' | 'guard' | null;
  companyId: string | null;
  isPlatformAdmin: boolean;
  /** True when a one-time code was verified for this session. */
  mfaPassed: boolean;
}
export interface LoginRow {
  id: string;
  passwordHash: string | null;
  status: 'INVITED' | 'ACTIVE' | 'DISABLED';
  mfaEnabled: boolean;
  /** Demo sandbox users are exempt from the second step (doc 03). */
  isSandbox: boolean;
  memberships: { building_id: string | null; company_id: string | null; role: string }[];
}
export interface DeviceRow {
  deviceId: string;
  buildingId: string;
  revokedAt: Date | null;
}
export interface ApprovalTokenRow {
  tokenId: string;
  accessRequestId: string;
  buildingId: string;
  companyId: string;
  recipientUserId: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  requestStatus: string;
}
export type OtpOutcome = 'ok' | 'bad_code' | 'locked' | 'closed' | 'unknown';

export interface AnonymousApi {
  authLookupUser(email: string): Promise<LoginRow | null>;
  resolveSession(tokenHash: string): Promise<SessionRow | null>;
  resolveDevice(keyHmac: string): Promise<DeviceRow | null>;
  resolvePassToken(tokenHash: string): Promise<{ passId: string; buildingId: string } | null>;
  resolveApprovalToken(tokenHash: string): Promise<ApprovalTokenRow | null>;
  acceptInvitation(tokenHash: string, passwordHash: string): Promise<string | null>;
  createPasswordReset(email: string, tokenHash: string, expiresAt: Date): Promise<string | null>;
  resetPassword(tokenHash: string, passwordHash: string): Promise<string | null>;
  otpAttempt(
    challengeId: string,
    codeHash: string,
  ): Promise<{ userId: string | null; outcome: OtpOutcome }>;
}

export function anonymousApi(db: PrismaClient): AnonymousApi {
  return {
    async authLookupUser(email) {
      const rows = await db.$queryRaw<
        {
          id: string;
          password_hash: string | null;
          status: LoginRow['status'];
          mfa_enabled: boolean;
          is_sandbox: boolean;
          memberships: LoginRow['memberships'];
        }[]
      >`SELECT * FROM auth_lookup_user(${email})`;
      const r = rows[0];
      return r
        ? {
            id: r.id,
            passwordHash: r.password_hash,
            status: r.status,
            mfaEnabled: r.mfa_enabled,
            isSandbox: r.is_sandbox,
            memberships: r.memberships,
          }
        : null;
    },
    async resolveSession(tokenHash) {
      const rows = await db.$queryRaw<
        {
          session_id: string;
          user_id: string;
          device_id: string | null;
          active_building_id: string | null;
          expires_at: Date;
          revoked_at: Date | null;
          user_status: SessionRow['userStatus'];
          role: SessionRow['role'];
          company_id: string | null;
          is_platform_admin: boolean;
          mfa_passed: boolean;
        }[]
      >`SELECT * FROM resolve_session(${tokenHash})`;
      const r = rows[0];
      return r
        ? {
            sessionId: r.session_id,
            userId: r.user_id,
            deviceId: r.device_id,
            activeBuildingId: r.active_building_id,
            expiresAt: r.expires_at,
            revokedAt: r.revoked_at,
            userStatus: r.user_status,
            role: r.role,
            companyId: r.company_id,
            isPlatformAdmin: r.is_platform_admin,
            mfaPassed: r.mfa_passed,
          }
        : null;
    },
    async resolveDevice(keyHmac) {
      const rows = await db.$queryRaw<
        { device_id: string; building_id: string; revoked_at: Date | null }[]
      >`
        SELECT * FROM resolve_device(${keyHmac})`;
      const r = rows[0];
      return r
        ? { deviceId: r.device_id, buildingId: r.building_id, revokedAt: r.revoked_at }
        : null;
    },
    async resolvePassToken(tokenHash) {
      const rows = await db.$queryRaw<
        { pass_id: string; building_id: string }[]
      >`SELECT * FROM resolve_pass_token(${tokenHash})`;
      const r = rows[0];
      return r ? { passId: r.pass_id, buildingId: r.building_id } : null;
    },
    async resolveApprovalToken(tokenHash) {
      const rows = await db.$queryRaw<
        {
          token_id: string;
          access_request_id: string;
          building_id: string;
          company_id: string;
          recipient_user_id: string | null;
          expires_at: Date;
          used_at: Date | null;
          request_status: string;
        }[]
      >`SELECT * FROM resolve_approval_token(${tokenHash})`;
      const r = rows[0];
      return r
        ? {
            tokenId: r.token_id,
            accessRequestId: r.access_request_id,
            buildingId: r.building_id,
            companyId: r.company_id,
            recipientUserId: r.recipient_user_id,
            expiresAt: r.expires_at,
            usedAt: r.used_at,
            requestStatus: r.request_status,
          }
        : null;
    },
    async acceptInvitation(tokenHash, passwordHash) {
      const rows = await db.$queryRaw<
        { id: string | null }[]
      >`SELECT accept_invitation(${tokenHash}, ${passwordHash}) AS id`;
      return rows[0]?.id ?? null;
    },
    async createPasswordReset(email, tokenHash, expiresAt) {
      const rows = await db.$queryRaw<{ id: string | null }[]>`
        SELECT create_password_reset(${email}, ${tokenHash}, ${expiresAt}::timestamptz) AS id`;
      return rows[0]?.id ?? null;
    },
    async resetPassword(tokenHash, passwordHash) {
      const rows = await db.$queryRaw<
        { id: string | null }[]
      >`SELECT reset_password(${tokenHash}, ${passwordHash}) AS id`;
      return rows[0]?.id ?? null;
    },
    async otpAttempt(challengeId, codeHash) {
      const rows = await db.$queryRaw<{ out_user_id: string | null; out_outcome: OtpOutcome }[]>`
        SELECT * FROM otp_attempt(${challengeId}::uuid, ${codeHash})`;
      const r = rows[0];
      return { userId: r?.out_user_id ?? null, outcome: r?.out_outcome ?? 'unknown' };
    },
  };
}
