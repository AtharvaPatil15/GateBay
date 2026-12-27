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
  /** When the session was last used (recorded at most every five minutes). */
  lastSeenAt: Date;
  /** The public key of the browser this device session belongs to, once it is registered (known issue 17). */
  proofKey: string | null;
  /** The session ended because its device was revoked, in the last 72 hours (known issue 21). */
  revokedWithDevice: boolean;
}
/** An entry handed over by a phone whose device was revoked. No direction: the vehicle was turned away. */
export interface RevokedEvent {
  id: string;
  plate: string;
  direction: 'IN' | 'OUT' | null;
  at: Date;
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
export interface ApprovalPage {
  plate: string;
  purpose: string | null;
  companyName: string;
  buildingName: string;
  status: string;
  deadlineAt: Date;
  hardDeadlineAt: Date;
  tokenUsed: boolean;
  tokenExpired: boolean;
}
export interface PassPage {
  visitorName: string;
  plate: string | null;
  validFrom: Date;
  validTo: Date;
  maxEntries: number;
  entriesUsed: number;
  status: string;
  companyName: string;
  buildingName: string;
  timeZone: string;
}
export interface DecisionOutcome {
  status: 'approved' | 'declined' | 'closed' | 'token_expired' | 'forbidden' | 'not_found';
  current: string | null;
  requestId: string | null;
}
export type OtpOutcome = 'ok' | 'bad_code' | 'locked' | 'closed' | 'unknown';

export interface AnonymousApi {
  authLookupUser(email: string): Promise<LoginRow | null>;
  resolveSession(tokenHash: string): Promise<SessionRow | null>;
  /** Records that the session is in use (the database ignores calls more often than every five minutes). */
  touchSession(sessionId: string): Promise<void>;
  /** Lists what a revoked phone still held as sync issues. 'full': the device reached its limit, some were left out. */
  quarantine(tokenHash: string, events: RevokedEvent[]): Promise<'ok' | 'full' | 'refused'>;
  resolveDevice(keyHmac: string): Promise<DeviceRow | null>;
  resolvePassToken(tokenHash: string): Promise<{ passId: string; buildingId: string } | null>;
  resolveApprovalToken(tokenHash: string): Promise<ApprovalTokenRow | null>;
  /** What the link's page shows. Reads only. */
  approvalPage(tokenHash: string): Promise<ApprovalPage | null>;
  /** The answer from a link. The token is used up in the same step that changes the request. */
  decideWithToken(tokenHash: string, approve: boolean): Promise<DecisionOutcome>;
  passPage(tokenHash: string): Promise<PassPage | null>;
  acceptInvitation(tokenHash: string, passwordHash: string): Promise<string | null>;
  createPasswordReset(email: string, tokenHash: string, expiresAt: Date): Promise<string | null>;
  resetPassword(tokenHash: string, passwordHash: string): Promise<string | null>;
  /** Whose invitation or reset link this is, or null when it is unknown, used or expired. Does not use it up. */
  authTokenAccount(
    tokenHash: string,
    kind: 'INVITATION' | 'PASSWORD_RESET',
  ): Promise<{ email: string } | null>;
  /** After a right code, `passwordHash` is the one the code step was opened with. */
  otpAttempt(
    challengeId: string,
    codeHash: string,
  ): Promise<{ userId: string | null; outcome: OtpOutcome; passwordHash: string | null }>;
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
          last_seen_at: Date;
          proof_key: string | null;
          revoked_with_device: boolean;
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
            lastSeenAt: r.last_seen_at,
            proofKey: r.proof_key,
            revokedWithDevice: r.revoked_with_device,
          }
        : null;
    },
    async touchSession(sessionId) {
      await db.$executeRaw`SELECT session_touch(${sessionId}::uuid)`;
    },
    async quarantine(tokenHash, events) {
      const rows = await db.$queryRaw<{ r: 'ok' | 'full' | 'refused' }[]>`
        SELECT gate_quarantine(${tokenHash}, ${JSON.stringify(events)}::jsonb) AS r`;
      return rows[0]!.r;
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
    async approvalPage(tokenHash) {
      const rows = await db.$queryRaw<
        {
          plate_norm: string;
          purpose: string | null;
          company_name: string;
          building_name: string;
          status: string;
          deadline_at: Date;
          hard_deadline_at: Date;
          token_used: boolean;
          token_expired: boolean;
        }[]
      >`SELECT * FROM approval_public(${tokenHash})`;
      const r = rows[0];
      return r
        ? {
            plate: r.plate_norm,
            purpose: r.purpose,
            companyName: r.company_name,
            buildingName: r.building_name,
            status: r.status,
            deadlineAt: r.deadline_at,
            hardDeadlineAt: r.hard_deadline_at,
            tokenUsed: r.token_used,
            tokenExpired: r.token_expired,
          }
        : null;
    },
    async decideWithToken(tokenHash, approve) {
      const rows = await db.$queryRaw<
        {
          out_status: DecisionOutcome['status'];
          out_current: string | null;
          out_request: string | null;
        }[]
      >`SELECT * FROM request_decide(NULL::uuid, ${approve}, ${tokenHash})`;
      const r = rows[0];
      return {
        status: r?.out_status ?? 'not_found',
        current: r?.out_current ?? null,
        requestId: r?.out_request ?? null,
      };
    },
    async passPage(tokenHash) {
      const rows = await db.$queryRaw<
        {
          visitor_name: string;
          plate_norm: string | null;
          valid_from: Date;
          valid_to: Date;
          max_entries: number;
          entries_used: number;
          status: string;
          company_name: string;
          building_name: string;
          timezone: string;
        }[]
      >`SELECT * FROM pass_public(${tokenHash})`;
      const r = rows[0];
      return r
        ? {
            visitorName: r.visitor_name,
            plate: r.plate_norm,
            validFrom: r.valid_from,
            validTo: r.valid_to,
            maxEntries: r.max_entries,
            entriesUsed: r.entries_used,
            status: r.status,
            companyName: r.company_name,
            buildingName: r.building_name,
            timeZone: r.timezone,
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
    async authTokenAccount(tokenHash, kind) {
      const rows = await db.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM resolve_auth_token(${tokenHash}, ${kind}::auth_token_kind)
         WHERE used_at IS NULL AND expires_at > now()`;
      const id = rows[0]?.user_id;
      if (!id) return null;
      // The link says who this is, so their own row is read as them, under the ordinary policy.
      const [, own] = await db.$transaction([
        db.$executeRaw`SELECT set_config('app.user_id', ${id}, true)`,
        db.$queryRaw<{ email: string }[]>`SELECT email FROM "user" WHERE id = ${id}::uuid`,
      ]);
      return own[0] ? { email: own[0].email } : null;
    },
    async otpAttempt(challengeId, codeHash) {
      const rows = await db.$queryRaw<
        { out_user_id: string | null; out_outcome: OtpOutcome; out_password_hash: string | null }[]
      >`SELECT * FROM otp_attempt(${challengeId}::uuid, ${codeHash})`;
      const r = rows[0];
      return {
        userId: r?.out_user_id ?? null,
        outcome: r?.out_outcome ?? 'unknown',
        passwordHash: r?.out_password_hash ?? null,
      };
    },
  };
}
