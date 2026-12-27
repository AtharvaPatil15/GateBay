import { randomUUID } from 'node:crypto';
import {
  appendAudit,
  changeMembership,
  dbErrorCode,
  inviteUser,
  openCodeStep,
  openSession,
  registerSessionKey,
  revokeDevice,
  setUserStatus,
  type Db,
  type Limit,
  type LimitUse,
  type LoginRow,
  type Tx,
} from '@gatebay/db';
import {
  AppError,
  burnPasswordCheck,
  deviceKeyHmac,
  checkPassword,
  conflict,
  forbidden,
  hashPassword,
  hashToken,
  hmac,
  invalid,
  newOtpCode,
  newToken,
  notFound,
  safeEqual,
  verifyPassword,
} from '@gatebay/shared';
import { z } from 'zod';
import type { Config } from '../config';
import type { Mailer } from '../mail';
import { limitAddress } from '../network';
import { readPublicKey } from '../proof';
import { KnownDevices, type KnownDeviceCookie } from './known-device';
import { toTenant, type AuthContext, type Role } from './types';

const SESSION_HOURS = 12;
/** Managers and company admins are signed out after this long without use (doc 05). Guards on a tablet are not. */
export const ADMIN_IDLE_MS = 30 * 60_000;
const OTP_MINUTES = 10;
const INVITE_DAYS = 7;
const RESET_HOURS = 1;

const emailSchema = z.string().trim().toLowerCase().email().max(254);

// Limits over 15 minutes, counted in the database.
const QUARTER = 15 * 60;
const BY_EMAIL: Limit = { name: 'login', max: 5, seconds: QUARTER }; // per email and client, so a stranger cannot lock the owner out
const BY_EMAIL_ANYWHERE: Limit = { name: 'login-email', max: 50, seconds: QUARTER }; // per email alone, against guessing from many clients
const BY_IP: Limit = { name: 'login-ip', max: 30, seconds: QUARTER };
const BY_UNTRUSTED: Limit = { name: 'login-untrusted', max: 600, seconds: QUARTER }; // shared ceiling used only when no client address is available
const BY_DEVICE: Limit = { name: 'login-device', max: 5, seconds: QUARTER }; // per known device, in place of all of the above
const CODES: Limit = { name: 'codes', max: 5, seconds: QUARTER }; // one-time codes sent, per email
const CODES_DEVICE: Limit = { name: 'codes-device', max: 5, seconds: QUARTER }; // the same, for a known device
const RESETS: Limit = { name: 'reset', max: 5, seconds: QUARTER }; // per email and client
const RESETS_BY_IP: Limit = { name: 'reset-ip', max: 30, seconds: QUARTER }; // per client, whatever the emails
const RESETS_UNTRUSTED: Limit = { name: 'reset-untrusted', max: 300, seconds: QUARTER }; // as BY_UNTRUSTED
const UNKNOWN: Limit = { name: 'unknown', max: 1, seconds: 1 }; // stops nobody: see requestPasswordReset
const RESETS_BY_EMAIL: Limit = { name: 'reset-email', max: 10, seconds: QUARTER }; // per email alone

interface NewSession {
  step: 'done';
  token: string;
  expiresAt: Date;
  role: Role;
}
export type LoginResult =
  | (NewSession & { knownDevice: KnownDeviceCookie })
  /** `challengeId` goes back to `verifyCode` as it is. */
  | { step: 'code'; challengeId: string };
/** What the browser brings along: its address, when one can be trusted, and its known-device cookie. */
export interface Client {
  ip?: string;
  knownDevice?: string;
}

/** A gate phone whose session ended because its device was revoked in the last 72 hours. */
export interface RevokedPhone {
  tokenHash: string;
  csrf: string;
  /** Whose saved entries the phone may hand over: the same mark the page keeps them under. */
  userId: string;
  buildingId: string;
  proofKey: string | null;
}

export interface AuthDeps {
  db: Db;
  config: Config;
  mailer: Mailer;
  now?: () => Date;
}

const linkInvalid = () =>
  new AppError('link_invalid', 400, 'This link has expired or was already used');

const PRIVILEGED = new Set(['platform_admin', 'building_manager', 'company_admin']);
const RANK: Record<string, number> = {
  platform_admin: 0,
  building_manager: 1,
  company_admin: 2,
  guard: 3,
};

/** Everything about who a person is and whether they may come in. */
export class AuthService {
  private readonly now: () => Date;
  private readonly known: KnownDevices;

  constructor(private readonly d: AuthDeps) {
    this.now = d.now ?? (() => new Date());
    this.known = new KnownDevices(d.config.APP_SECRET);
  }

  /** With no trustworthy address, a high shared ceiling stands in: a backstop against floods, not a per-client limit. */
  private ipUse(ip: string | undefined): LimitUse {
    return ip ? [BY_IP, limitAddress(ip)] : [BY_UNTRUSTED, '*'];
  }
  /** With no trustworthy address every client shares one count per email, so the limit stays at five there. */
  private emailUse(email: string, ip: string | undefined): LimitUse {
    return [BY_EMAIL, `${email}|${ip ? limitAddress(ip) : '*untrusted*'}`];
  }
  private plus(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }
  private codeHash(challengeId: string, code: string): string {
    return hmac(this.d.config.APP_SECRET, `otp:${challengeId}:${code}`);
  }
  /** Marks a code step that was opened from a known device, so `verifyCode` knows it without being told the email. */
  private challengeMark(challengeId: string): string {
    return hmac(this.d.config.APP_SECRET, `known-challenge:${challengeId}`);
  }
  csrfFor(sessionId: string): string {
    return hmac(this.d.config.APP_SECRET, `csrf:${sessionId}`);
  }
  deviceKeyHash(key: string): string {
    return deviceKeyHmac(this.d.config.APP_SECRET, key);
  }

  // ---------------------------------------------------------------- sign in

  async login(
    input: {
      email: string;
      password: string;
      deviceKey?: string;
      /** Of the browser that signs in on a device: the session belongs to it from its first moment (known issue 17). */
      publicKey?: string;
    } & Client,
  ): Promise<LoginResult> {
    const proofKey = readPublicKey(input.publicKey);
    if (input.publicKey !== undefined && !proofKey) throw invalid('browser_key_missing');
    const parsed = emailSchema.safeParse(input.email);
    const email = parsed.success ? parsed.data : '';
    const { limits, anonymous } = this.d.db;

    // A browser this person has used before has a count of its own, so nobody else's wrong passwords can lock it out
    // (known issue 61). The extra lookup runs only for a mark this server signed for this very email, so it tells a
    // stranger nothing. A mark from before a password reset, or for a disabled account, counts as no mark.
    const mark = email ? this.known.find(input.knownDevice, email, this.now()) : null;
    const owner = mark ? await anonymous.authLookupUser(email) : null;
    const device =
      mark &&
      owner?.passwordHash &&
      owner.status === 'ACTIVE' &&
      this.known.passwordTag(mark.id, owner.passwordHash) === mark.passwordTag
        ? mark.id
        : null;

    // The attempt is counted now, before the slow password check, so parallel guesses cannot all slip under the limit.
    // A success clears the count for this email and client, and gives back one attempt on the two wider counts.
    // The cap per email is not cleared: the owner signing in must not hand an attacker a fresh allowance.
    const own: LimitUse = device ? [BY_DEVICE, device] : this.emailUse(email, input.ip);
    const wider: LimitUse[] = device ? [] : [[BY_EMAIL_ANYWHERE, email], this.ipUse(input.ip)];
    if (!(await limits.take(own, ...wider))) throw new AppError('too_many_attempts', 429);
    const succeeded = async (): Promise<void> => {
      await limits.clear(own);
      await limits.refund(...wider);
    };
    const bad = async (): Promise<never> => {
      throw new AppError('invalid_credentials', 401);
    };

    const user = owner ?? (parsed.success ? await anonymous.authLookupUser(email) : null);
    if (!user || !user.passwordHash || user.status !== 'ACTIVE') {
      // same cost whether or not the address exists: the password check, and the transaction that records a failure
      await burnPasswordCheck(input.password);
      if (user) await this.auditAuth(user, 'auth.login_failed', { reason: 'not_active' });
      else await this.idleWrite();
      return bad();
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      await this.auditAuth(user, 'auth.login_failed', { reason: 'bad_password' });
      return bad();
    }
    // The password was right, but a reset, or somebody disabling the person, came in between.
    const changed = async (): Promise<never> => {
      await this.auditAuth(user, 'auth.login_failed', { reason: 'account_changed' });
      return bad();
    };

    const roles = user.memberships.map((m) => m.role);
    // The second step follows the person's current roles, not a stored flag, so a role change cannot skip it.
    const needsCode = !user.isSandbox && roles.some((r) => PRIVILEGED.has(r));

    let deviceId: string | null = null;
    let deviceBuilding: string | null = null;
    if (input.deviceKey) {
      let dev = await this.d.db.anonymous.resolveDevice(this.deviceKeyHash(input.deviceKey));
      // A phone registered before APP_SECRET changed. The key itself still has to be right.
      for (const old of this.d.config.APP_SECRET_PREVIOUS)
        dev ??= await this.d.db.anonymous.resolveDevice(deviceKeyHmac(old, input.deviceKey));
      const isGuardThere =
        dev && user.memberships.some((m) => m.role === 'guard' && m.building_id === dev.buildingId);
      // A device is for guards only. Someone who also holds a manager or admin role signs in the normal way, with a code.
      if (
        !dev ||
        dev.revokedAt ||
        !isGuardThere ||
        needsCode ||
        roles.some((r) => PRIVILEGED.has(r))
      ) {
        await this.auditAuth(user, 'auth.login_failed', { reason: 'bad_device' });
        return bad();
      }
      deviceId = dev.deviceId;
      deviceBuilding = dev.buildingId;
    } else if (roles.length > 0 && roles.every((r) => r === 'guard')) {
      // Guards sign in only on a registered device. The answer is the same as for a wrong password,
      // so a correct guessed password cannot be told apart from a wrong one.
      await this.auditAuth(user, 'auth.login_failed', { reason: 'device_required' });
      return bad();
    }

    if (needsCode && !deviceId) {
      // Codes are limited per address across challenges (5 guesses each), and this count is not cleared by a
      // correct password, so a stolen password cannot be turned into unlimited code guesses.
      if (!(await limits.take(device ? [CODES_DEVICE, device] : [CODES, email])))
        throw new AppError('too_many_attempts', 429);
      const challengeId = randomUUID();
      const code = newOtpCode();
      const { passwordHash } = user;
      const open = await this.d.db.withContext({ userId: user.id }, (tx) =>
        openCodeStep(tx, {
          id: challengeId,
          passwordHash,
          codeHash: this.codeHash(challengeId, code),
          expiresAt: this.plus(OTP_MINUTES * 60_000),
        }),
      );
      if (!open) return changed();
      // Waited for, unlike a reset message: only somebody with the right password gets here, and has to know if it failed.
      await this.d.mailer.send({
        to: email,
        subject: 'Your GateBay sign-in code',
        text: `Your sign-in code is ${code}. It works once and expires in ${OTP_MINUTES} minutes.`,
      });
      await succeeded();
      return {
        step: 'code',
        challengeId: device ? `${challengeId}.${this.challengeMark(challengeId)}` : challengeId,
      };
    }
    const session = await this.startSession(user, deviceId, deviceBuilding, false, proofKey);
    if (!session) return changed();
    await succeeded();
    return {
      ...session,
      knownDevice: this.known.add(input.knownDevice, email, user.passwordHash, this.now()),
    };
  }

  async verifyCode(input: { challengeId: string; code: string } & Client): Promise<LoginResult> {
    const [challengeId = '', mark] = input.challengeId.split('.');
    // A step opened from a known device is not held up by what others did from the same address. The database allows
    // five tries per code, and a device gets five codes.
    const known = mark !== undefined && safeEqual(mark, this.challengeMark(challengeId));
    const uses = known ? [] : [this.ipUse(input.ip)];
    // counted before the work, refunded on success
    if (!(await this.d.db.limits.take(...uses))) throw new AppError('too_many_attempts', 429);
    const idOk = z.string().uuid().safeParse(challengeId).success;
    const codeOk = /^\d{6}$/.test(input.code);
    if (!idOk || !codeOk) throw new AppError('invalid_code', 401);
    const r = await this.d.db.anonymous.otpAttempt(
      challengeId,
      this.codeHash(challengeId, input.code),
    );
    if (r.outcome !== 'ok' || !r.userId) {
      throw new AppError(
        r.outcome === 'locked' || r.outcome === 'closed' ? 'code_expired' : 'invalid_code',
        401,
      );
    }
    const email = await this.emailOfId(r.userId);
    const user = await this.d.db.anonymous.authLookupUser(email);
    if (!user || !r.passwordHash || user.status !== 'ACTIVE')
      throw new AppError('invalid_code', 401);
    await this.d.db.limits.refund(...uses);
    // With the password this code step was opened with, not the one of the lookup: a reset may have come in between.
    // Someone who became a guard meanwhile signs in again, on a tablet.
    const session = user.memberships.some((m) => PRIVILEGED.has(m.role))
      ? await this.startSession({ ...user, passwordHash: r.passwordHash }, null, null, true)
      : null;
    if (!session) throw new AppError('code_expired', 401);
    return {
      ...session,
      knownDevice: this.known.add(input.knownDevice, email, r.passwordHash, this.now()),
    };
  }

  /** Null when the account changed after `user` was looked up: nothing was opened then. */
  private async startSession(
    user: LoginRow,
    deviceId: string | null,
    deviceBuilding: string | null,
    mfaPassed: boolean,
    proofKey: string | null = null,
  ): Promise<NewSession | null> {
    const sorted = [...user.memberships].sort((a, b) => (RANK[a.role] ?? 9) - (RANK[b.role] ?? 9));
    const active = deviceBuilding ?? sorted.find((m) => m.building_id)?.building_id ?? null;
    const role = (sorted.find((m) => m.building_id === active)?.role ?? sorted[0]?.role) as
      Role | undefined;
    if (!role) throw new AppError('invalid_credentials', 401);
    const token = newToken();
    const expiresAt = this.plus(SESSION_HOURS * 3_600_000);
    const company = sorted.find((m) => m.building_id === active)?.company_id ?? undefined;
    const opened = await this.d.db.withContext(
      {
        userId: user.id,
        ...(active ? { buildingId: active } : {}),
        ...(company ? { companyId: company } : {}),
        role,
      },
      async (tx) => {
        const ok = await openSession(tx, {
          passwordHash: user.passwordHash,
          role,
          buildingId: active,
          deviceId,
          mfaPassed,
          tokenHash: hashToken(token),
          expiresAt,
          proofKey: deviceId ? proofKey : null,
        });
        if (!ok) return false;
        await appendAudit(tx, {
          actorKind: deviceId ? 'DEVICE' : 'USER',
          actorId: user.id,
          buildingId: active,
          action: 'auth.login',
          subjectType: 'user',
          subjectId: user.id,
          detail: { device: deviceId !== null },
        });
        return true;
      },
    );
    return opened ? { step: 'done', token, expiresAt, role } : null;
  }

  // ---------------------------------------------------------------- the session cookie

  /** Resolves a cookie value into who is calling, or null. Never throws for a bad cookie. */
  async authenticate(token: string | undefined): Promise<AuthContext | null> {
    if (!token || token.length < 20 || token.length > 200) return null;
    const s = await this.d.db.anonymous.resolveSession(hashToken(token));
    if (!s || s.revokedAt || s.expiresAt <= this.now() || s.userStatus !== 'ACTIVE') return null;
    const role: Role | null = s.role ?? (s.isPlatformAdmin ? 'platform_admin' : null);
    if (!role) return null;
    const kind = await this.sessionKind(s.sessionId);
    if (kind === 'expired') return null; // a sandbox past its limits is signed out, never an ordinary session
    const sandbox = kind === 'live';
    // Idle limit for privileged roles on a normal session (a demo sandbox has its own 24 hour idle rule).
    if (!sandbox && !s.deviceId && PRIVILEGED.has(role)) {
      const idle = this.now().getTime() - s.lastSeenAt.getTime();
      if (idle > ADMIN_IDLE_MS) return null;
      if (idle > 5 * 60_000)
        await this.d.db.anonymous.touchSession(s.sessionId).catch(() => undefined);
    }
    return {
      ...(sandbox ? { sandbox: true } : {}),
      userId: s.userId,
      sessionId: s.sessionId,
      deviceId: s.deviceId,
      buildingId: s.activeBuildingId,
      companyId: s.companyId,
      role,
      csrf: this.csrfFor(s.sessionId),
      mfaPassed: s.mfaPassed,
      ...(s.deviceId ? { proofKey: s.proofKey } : {}),
    };
  }

  /** For a cookie that no longer signs anyone in: whether that is because the manager revoked the device. */
  async revokedPhone(token: string | undefined): Promise<RevokedPhone | null> {
    if (!token || token.length < 20 || token.length > 200) return null;
    const tokenHash = hashToken(token);
    const s = await this.d.db.anonymous.resolveSession(tokenHash);
    if (!s?.revokedWithDevice || !s.activeBuildingId) return null;
    return {
      tokenHash,
      csrf: this.csrfFor(s.sessionId),
      userId: s.userId,
      buildingId: s.activeBuildingId,
      proofKey: s.proofKey,
    };
  }

  /**
   * Ties a gate phone's session to the browser it was started in: from then on every gate call must be signed by the
   * key only that browser holds, so a copied cookie is no use elsewhere (known issue 17).
   */
  async registerSessionKey(auth: AuthContext, input: unknown): Promise<void> {
    if (!auth.deviceId) throw forbidden();
    const key = readPublicKey(input);
    if (!key) throw invalid('invalid_key');
    const r = await this.d.db.withContext(toTenant(auth), async (tx) => {
      const r = await registerSessionKey(tx, auth.sessionId, key);
      if (r === 'registered')
        await appendAudit(tx, {
          actorKind: 'DEVICE',
          actorId: auth.userId,
          buildingId: auth.buildingId,
          action: 'auth.session_key_registered',
          subjectType: 'session',
          subjectId: auth.sessionId,
        });
      return r;
    });
    // Another browser has this session, or this one lost its key. Either way only a new sign-in helps.
    if (r === 'taken') throw new AppError('proof_key_taken', 401);
  }

  /** Asked at most once a minute per session; the answer also keeps a live sandbox from expiring while it is used. */
  private readonly sandboxSeen = new Map<
    string,
    { kind: 'none' | 'live' | 'expired'; at: number }
  >();
  private async sessionKind(sessionId: string): Promise<'none' | 'live' | 'expired'> {
    const t = this.now().getTime();
    const hit = this.sandboxSeen.get(sessionId);
    if (hit && t - hit.at < 60_000) return hit.kind;
    const kind = await this.d.db.demo.sessionKind(sessionId);
    if (this.sandboxSeen.size > 5000) this.sandboxSeen.clear();
    this.sandboxSeen.set(sessionId, { kind, at: t });
    return kind;
  }

  /**
   * Starts a session for a person in a demo sandbox, with no password. Refuses anyone who is not a sandbox user,
   * so this can never open a real account. `deviceId` is the sandbox's own tablet, for the guard role.
   */
  async startDemoSession(
    email: string,
    deviceId: string | null,
    buildingId: string | null,
  ): Promise<{ token: string; expiresAt: Date; role: Role }> {
    const user = await this.d.db.anonymous.authLookupUser(email);
    if (!user || !user.isSandbox || user.status !== 'ACTIVE') throw forbidden('forbidden');
    const r = await this.startSession(user, deviceId, deviceId ? buildingId : null, false);
    if (!r) throw forbidden('forbidden');
    return { token: r.token, expiresAt: r.expiresAt, role: r.role };
  }

  /** Demo role switch: the target comes from the caller's own sandbox (read from the session), and the old session ends. */
  async demoSwitch(
    auth: AuthContext,
    role: string,
  ): Promise<{ token: string; expiresAt: Date; role: Role }> {
    if (!auth.sandbox) throw forbidden('forbidden');
    if (!['guard', 'company_admin', 'building_manager'].includes(role))
      throw invalid('invalid_role');
    const t = await this.d.db.demo.target(auth.sessionId, role);
    if (!t) throw notFound();
    const next = await this.startDemoSession(t.email, t.deviceId, t.buildingId);
    await this.d.db.withContext(toTenant(auth), async (tx) => {
      await tx.session.updateMany({
        where: { id: auth.sessionId, revoked_at: null },
        data: { revoked_at: this.now() },
      });
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId: auth.buildingId,
        action: 'auth.logout',
        detail: { reason: 'role_switch' },
      });
    });
    this.sandboxSeen.delete(auth.sessionId);
    return next;
  }

  checkCsrf(auth: Pick<AuthContext, 'csrf'>, header: string | null | undefined): void {
    if (!header || !safeEqual(header, auth.csrf)) throw forbidden('csrf');
  }

  async logout(auth: AuthContext): Promise<void> {
    await this.d.db.withContext(toTenant(auth), async (tx) => {
      await tx.session.updateMany({
        where: { id: auth.sessionId, revoked_at: null },
        data: { revoked_at: this.now() },
      });
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId: auth.buildingId,
        action: 'auth.logout',
      });
    });
  }

  async switchBuilding(auth: AuthContext, buildingId: string): Promise<void> {
    if (auth.deviceId) throw forbidden(); // a device session stays in the building it was registered for
    await this.d.db.withContext({ userId: auth.userId }, async (tx) => {
      const roles = await tx.membership.findMany({
        where: { user_id: auth.userId, building_id: buildingId },
        select: { role: true },
      });
      if (roles.length === 0) throw notFound();
      // Moving into a manager or admin role needs the second step to have been done for this session
      // (people in the demo sandbox are exempt, as at sign-in).
      if (roles.some((r) => PRIVILEGED.has(r.role)) && !auth.mfaPassed) {
        const u = await tx.user.findFirst({
          where: { id: auth.userId },
          select: { sandbox_id: true },
        });
        if (!u?.sandbox_id) throw forbidden('mfa_required');
      }
      await tx.session.updateMany({
        where: { id: auth.sessionId, revoked_at: null },
        data: { active_building_id: buildingId },
      });
    });
  }

  async listSessions(auth: AuthContext) {
    return this.d.db.withContext(toTenant(auth), async (tx) => {
      const rows = await tx.session.findMany({
        where: { user_id: auth.userId, revoked_at: null, expires_at: { gt: this.now() } },
        select: { id: true, created_at: true, expires_at: true, device_id: true },
        orderBy: { created_at: 'desc' },
      });
      return rows.map((r) => ({ ...r, current: r.id === auth.sessionId }));
    });
  }

  async revokeSessions(auth: AuthContext, sessionId: string | 'others'): Promise<number> {
    return this.d.db.withContext(toTenant(auth), async (tx) => {
      const where =
        sessionId === 'others'
          ? { user_id: auth.userId, revoked_at: null, id: { not: auth.sessionId } }
          : { user_id: auth.userId, revoked_at: null, id: sessionId };
      const r = await tx.session.updateMany({ where, data: { revoked_at: this.now() } });
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId: auth.buildingId,
        action: 'auth.sessions_revoked',
        detail: { count: r.count },
      });
      return r.count;
    });
  }

  // ---------------------------------------------------------------- invitations and password reset

  async invite(
    auth: AuthContext,
    a: {
      email: string;
      displayName: string;
      role: 'building_manager' | 'company_admin' | 'guard';
      companyId?: string | null;
    },
  ): Promise<void> {
    const email = emailSchema.safeParse(a.email);
    const name = z.string().trim().min(1).max(100).safeParse(a.displayName);
    if (!email.success || !name.success)
      throw invalid('invalid_invite', [email.success ? 'displayName' : 'email']);
    if (!auth.buildingId && auth.role !== 'platform_admin') throw forbidden();
    // A person invited from a sandbox would be a real account (no sandbox_id) that outlives the sandbox. Not allowed.
    if (auth.sandbox) throw forbidden('forbidden');
    const buildingId = auth.buildingId;
    if (!buildingId) throw invalid('building_required');
    if (a.role === 'company_admin' && !a.companyId) throw invalid('company_required');
    const token = newToken();
    try {
      await this.d.db.withContext(toTenant(auth), async (tx) => {
        const id = await inviteUser(tx, {
          email: email.data,
          displayName: name.data,
          role: a.role,
          buildingId,
          companyId: a.role === 'company_admin' ? (a.companyId ?? null) : null,
          tokenHash: hashToken(token),
          expiresAt: this.plus(INVITE_DAYS * 86_400_000),
        });
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId,
          action: 'user.invited',
          subjectType: 'user',
          subjectId: id,
          detail: { role: a.role },
        });
      });
    } catch (e) {
      const code = dbErrorCode(e);
      if (code === '23505') throw conflict('email_unavailable', 'That address cannot be invited');
      if (code === '42501') throw forbidden();
      if (code === '23503' || code === '23514') throw invalid('invalid_invite');
      throw e;
    }
    await this.d.mailer.send({
      to: email.data,
      subject: 'You have been invited to GateBay',
      text: `Set your password here: ${this.d.config.APP_URL}/accept?token=${token}\nThe link works once and expires in ${INVITE_DAYS} days.`,
    });
  }

  /** Sets the first password. The browser becomes a known device, so nobody can lock a new person out beforehand. */
  async acceptInvitation(
    token: string,
    password: string,
    client: Client = {},
  ): Promise<KnownDeviceCookie> {
    const email = await this.checkNewPassword(token, 'INVITATION', password);
    const passwordHash = await hashPassword(password);
    const ok = await this.d.db.anonymous.acceptInvitation(hashToken(token), passwordHash);
    if (!ok) throw linkInvalid();
    return this.known.add(client.knownDevice, email, passwordHash, this.now());
  }

  /**
   * The password rules, with the email of the account the link belongs to. Returns that email. A link that is not valid
   * ends here, before the slow hashing: nobody needs a link to call this, so it must cost little.
   */
  private async checkNewPassword(
    token: string,
    kind: 'INVITATION' | 'PASSWORD_RESET',
    password: string,
  ): Promise<string> {
    const account = await this.d.db.anonymous.authTokenAccount(hashToken(token), kind);
    const check = checkPassword(password, account?.email ?? '');
    if (!check.ok) throw invalid(`password_${check.reason}`);
    if (!account) throw linkInvalid();
    return account.email;
  }

  /**
   * Always resolves the same way, so it cannot be used to find out who has an account. The message is sent after the
   * answer: waiting for it, or passing on its failure, would tell a known address from an unknown one.
   */
  async requestPasswordReset(emailInput: string, ip?: string): Promise<void> {
    const parsed = emailSchema.safeParse(emailInput);
    if (!parsed.success) return;
    const allowed = await this.d.db.limits.take(
      [RESETS, `${parsed.data}|${ip ? limitAddress(ip) : ''}`],
      [RESETS_BY_EMAIL, parsed.data],
      ip ? [RESETS_BY_IP, limitAddress(ip)] : [RESETS_UNTRUSTED, '*'],
    );
    if (!allowed) return;
    const token = newToken();
    // The second call is there so that an unknown address, for which the first writes nothing, waits for a write too.
    const [userId] = await Promise.all([
      this.d.db.anonymous.createPasswordReset(
        parsed.data,
        hashToken(token),
        this.plus(RESET_HOURS * 3_600_000),
      ),
      this.d.db.limits.take([UNKNOWN, newToken()]),
    ]);
    if (!userId) return;
    void this.sendLater({
      to: parsed.data,
      subject: 'Reset your GateBay password',
      text: `Choose a new password here: ${this.d.config.APP_URL}/reset?token=${token}\nThe link works once and expires in ${RESET_HOURS} hour.`,
    });
  }

  /** Never rejects. The log gets the kind of failure only: a mail error can quote the address or the message. */
  private async sendLater(mail: Parameters<Mailer['send']>[0]): Promise<void> {
    try {
      await this.d.mailer.send(mail);
    } catch (e) {
      console.error('password reset message failed', e instanceof Error ? e.name : 'unknown');
    }
  }

  /**
   * Sets a new password. This is also the way back in for somebody whose email others have locked: the counts on that
   * email start again, once per link, and links go only to the mailbox. The browser becomes a known device, so filling
   * the counts again, or a full count on its address, does not stop the sign-in that follows.
   */
  async resetPassword(
    token: string,
    password: string,
    client: Client = {},
  ): Promise<KnownDeviceCookie> {
    const email = await this.checkNewPassword(token, 'PASSWORD_RESET', password);
    const passwordHash = await hashPassword(password);
    const id = await this.d.db.anonymous.resetPassword(hashToken(token), passwordHash);
    if (!id) throw linkInvalid();
    await this.d.db.limits.clear(
      this.emailUse(email, client.ip),
      [BY_EMAIL_ANYWHERE, email],
      [CODES, email],
    );
    return this.known.add(client.knownDevice, email, passwordHash, this.now());
  }

  // ---------------------------------------------------------------- people and devices (manager)

  async setStatus(auth: AuthContext, userId: string, status: 'ACTIVE' | 'DISABLED'): Promise<void> {
    const ok = await this.d.db.withContext(toTenant(auth), async (tx) => {
      const changed = await setUserStatus(tx, userId, status).catch((e) => {
        if (dbErrorCode(e) === '42501') throw forbidden();
        throw e;
      });
      if (changed)
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId: auth.buildingId,
          action: `user.${status.toLowerCase()}`,
          subjectType: 'user',
          subjectId: userId,
        });
      return changed;
    });
    // Enable changes nothing for someone who never set a password: they need a new invitation, not a missing-item message.
    if (!ok) throw status === 'ACTIVE' ? conflict('never_accepted') : notFound();
  }

  /**
   * Gives a person another role or company in this building, without a new invitation. `from` is what the manager saw,
   * so two managers changing the same person cannot undo each other unnoticed. Their sessions end; the next sign-in
   * follows the new role, including the second step for a company admin.
   */
  async changeMember(
    auth: AuthContext,
    userId: string,
    from: { role: string; companyId: string | null },
    to: { role: string; companyId: string | null },
  ): Promise<void> {
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    const member = z
      .object({ role: z.enum(['company_admin', 'guard']), companyId: z.string().uuid().nullable() })
      .transform((m) => (m.role === 'guard' ? { ...m, companyId: null } : m));
    const [f, t] = [member.safeParse(from), member.safeParse(to)];
    if (!f.success || !t.success) throw invalid('invalid_member');
    if (t.data.role === 'company_admin' && !t.data.companyId) throw invalid('company_required');
    let result;
    try {
      result = await this.d.db.withContext(toTenant(auth), (tx) =>
        changeMembership(tx, { userId, from: f.data, to: t.data }),
      );
    } catch (e) {
      const code = dbErrorCode(e);
      if (code === '42501') throw forbidden();
      if (code === '23503' || code === '23514') throw invalid('invalid_member');
      if (code === '23505') throw conflict('member_changed');
      throw e;
    }
    if (result === 'stale') throw conflict('member_changed');
  }

  /** Returns the device key. It is shown once and cannot be read again; only its keyed hash is stored. */
  async registerDevice(
    auth: AuthContext,
    label: string,
  ): Promise<{ deviceId: string; key: string }> {
    const name = z.string().trim().min(1).max(60).safeParse(label);
    if (!name.success) throw invalid('invalid_label');
    if (auth.role !== 'building_manager' || !auth.buildingId) throw forbidden();
    const key = newToken();
    const buildingId = auth.buildingId;
    const deviceId = await this.d.db.withContext(toTenant(auth), async (tx) => {
      const d = await tx.guard_device.create({
        data: { building_id: buildingId, label: name.data, key_hmac: this.deviceKeyHash(key) },
        select: { id: true },
      });
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId,
        action: 'device.registered',
        subjectType: 'guard_device',
        subjectId: d.id,
        detail: { label: name.data },
      });
      return d.id;
    });
    return { deviceId, key };
  }

  async revokeDevice(auth: AuthContext, deviceId: string): Promise<void> {
    const ok = await this.d.db.withContext(toTenant(auth), async (tx) => {
      const r = await revokeDevice(tx, deviceId).catch((e) => {
        if (dbErrorCode(e) === '42501') throw forbidden();
        throw e;
      });
      if (r)
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId: auth.buildingId,
          action: 'device.revoked',
          subjectType: 'guard_device',
          subjectId: deviceId,
        });
      return r;
    });
    if (!ok) throw notFound();
  }

  // ---------------------------------------------------------------- helpers

  /** Failed sign-ins of a known person are recorded in the building they belong to, never with the password. */
  private async auditAuth(
    user: LoginRow,
    action: string,
    detail: Record<string, string>,
  ): Promise<void> {
    const m = user.memberships.find((x) => x.building_id);
    try {
      await this.d.db.withContext(
        {
          userId: user.id,
          ...(m?.building_id ? { buildingId: m.building_id } : {}),
          role: m?.role ?? 'guard',
        },
        (tx: Tx) =>
          appendAudit(tx, {
            actorKind: 'USER',
            actorId: user.id,
            buildingId: m?.building_id ?? null,
            action,
            subjectType: 'user',
            subjectId: user.id,
            detail,
          }),
      );
    } catch {
      /* an audit failure must not turn a refused sign-in into a server error */
    }
  }

  /**
   * What `auditAuth` costs, for an email that is not in use: a transaction with one small write (a counter nobody reads,
   * gone at the next sweep). Without it a wrong password is answered measurably sooner when there is no account.
   */
  private async idleWrite(): Promise<void> {
    try {
      await this.d.db.withContext(
        { role: 'guard' },
        (tx) =>
          tx.$queryRaw`SELECT rate_limit_take(ARRAY[${hashToken(newToken())}], ARRAY[1], ARRAY[1])`,
      );
    } catch {
      /* as in auditAuth */
    }
  }

  private async emailOfId(userId: string): Promise<string> {
    const rows = await this.d.db.withContext({ userId }, (tx) =>
      tx.user.findMany({ where: { id: userId }, select: { email: true } }),
    );
    return rows[0]?.email ?? '';
  }
}
