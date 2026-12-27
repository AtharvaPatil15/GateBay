import type { Tx } from './index';

/** Calls that run inside withContext(): they rely on the context already set in the transaction. */

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export interface AuditEntry {
  actorKind: 'USER' | 'DEVICE' | 'SYSTEM' | 'SUPPORT';
  actorId?: string | null;
  buildingId?: string | null;
  action: string;
  subjectType?: string;
  subjectId?: string | null;
  /** Never put secrets, raw tokens or full phone numbers here (doc 03 section 2). */
  detail?: Record<string, Json>;
}

/** Appends an audit row. Plain insert with no RETURNING, because a guard may append but not read the log. */
export async function appendAudit(tx: Tx, e: AuditEntry): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
    VALUES (${e.buildingId ?? null}::uuid, ${e.actorKind}::audit_actor_kind, ${e.actorId ?? null}::uuid, ${e.action},
            ${e.subjectType ?? null}, ${e.subjectId ?? null}::uuid, ${JSON.stringify(e.detail ?? {})}::jsonb)`;
}

export async function inviteUser(
  tx: Tx,
  a: {
    email: string;
    displayName: string;
    role: 'building_manager' | 'company_admin' | 'guard';
    buildingId: string;
    companyId: string | null;
    tokenHash: string;
    expiresAt: Date;
  },
): Promise<string> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT invite_user(${a.email}, ${a.displayName}, ${a.role}::membership_role, ${a.buildingId}::uuid,
                       ${a.companyId}::uuid, ${a.tokenHash}, ${a.expiresAt}::timestamptz) AS id`;
  return rows[0]!.id;
}

export async function setUserStatus(
  tx: Tx,
  userId: string,
  status: 'ACTIVE' | 'DISABLED',
): Promise<boolean> {
  const rows = await tx.$queryRaw<
    { ok: boolean }[]
  >`SELECT set_user_status(${userId}::uuid, ${status}::user_status) AS ok`;
  return rows[0]!.ok;
}

/**
 * Opens a session for the person in the context, if the password hash that was checked is still theirs and they are
 * still active, with this role, on a tablet that is not revoked. False when any of that changed since.
 */
export async function openSession(
  tx: Tx,
  a: {
    passwordHash: string | null;
    role: string;
    buildingId: string | null;
    deviceId: string | null;
    mfaPassed: boolean;
    tokenHash: string;
    expiresAt: Date;
    /** The browser key a gate phone's session belongs to. Ignored for every other session. */
    proofKey: string | null;
  },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT session_open(${a.passwordHash}, ${a.role}::membership_role, ${a.buildingId}::uuid, ${a.deviceId}::uuid,
                        ${a.mfaPassed}, ${a.tokenHash}, ${a.expiresAt}::timestamptz, ${a.proofKey}) AS ok`;
  return rows[0]!.ok;
}

/** Opens a code step for the person in the context, under the same condition as `openSession`. */
export async function openCodeStep(
  tx: Tx,
  a: { id: string; passwordHash: string; codeHash: string; expiresAt: Date },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT code_step_open(${a.id}::uuid, ${a.passwordHash}, ${a.codeHash}, ${a.expiresAt}::timestamptz) AS ok`;
  return rows[0]!.ok;
}

type EditableRole = 'company_admin' | 'guard';
/** Changes one membership from what the caller saw to something else. 'stale' means it was changed in between. */
export async function changeMembership(
  tx: Tx,
  a: {
    userId: string;
    from: { role: EditableRole; companyId: string | null };
    to: { role: EditableRole; companyId: string | null };
  },
): Promise<'changed' | 'unchanged' | 'stale'> {
  const rows = await tx.$queryRaw<{ r: 'changed' | 'unchanged' | 'stale' }[]>`
    SELECT change_membership(${a.userId}::uuid, ${a.from.role}::membership_role, ${a.from.companyId}::uuid,
                             ${a.to.role}::membership_role, ${a.to.companyId}::uuid) AS r`;
  return rows[0]!.r;
}

export async function revokeDevice(tx: Tx, deviceId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT revoke_device(${deviceId}::uuid) AS ok`;
  return rows[0]!.ok;
}

/** Ties a device session to the key of one browser. The first key stays: another one is 'taken'. */
export async function registerSessionKey(
  tx: Tx,
  sessionId: string,
  publicKey: string,
): Promise<'registered' | 'same' | 'taken'> {
  const rows = await tx.$queryRaw<
    { r: 'registered' | 'same' | 'taken' }[]
  >`SELECT session_register_key(${sessionId}::uuid, ${publicKey}) AS r`;
  return rows[0]!.r;
}

/** The SQLSTATE of a database error, if there is one (for example 23505 unique violation, 42501 privilege). */
export function dbErrorCode(err: unknown): string | undefined {
  const prisma = (err as { code?: string })?.code;
  if (prisma === 'P2002') return '23505';
  if (prisma === 'P2003') return '23503';
  const e = err as {
    code?: string;
    meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
    cause?: { originalCode?: string; code?: string };
    message?: string;
  };
  const fromCause =
    e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.cause?.originalCode ?? e?.cause?.code;
  if (fromCause) return fromCause;
  if (e?.meta?.code && /^[0-9A-Z]{5}$/.test(e.meta.code)) return e.meta.code;
  const m = e?.message?.match(/\b(23505|42501|23503|23514|P0001)\b/);
  return m?.[1];
}

/** The unique index or constraint a database error names, if it names one. */
export function dbErrorConstraint(err: unknown): string | undefined {
  const e = err as {
    meta?: { driverAdapterError?: { cause?: { constraint?: { index?: string } } } };
  };
  return e?.meta?.driverAdapterError?.cause?.constraint?.index;
}
