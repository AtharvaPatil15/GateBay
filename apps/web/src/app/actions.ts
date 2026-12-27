'use server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AppError, forbidden, invalid, notFound } from '@gatebay/shared';
import { z } from 'zod';
import { plainInSandbox } from '../server/demo-text';
import { problemCode } from '../server/messages';
import { passWindow } from '../server/passes';
import { CSV_MAX_BYTES } from '../server/fleet';
import { services } from '../server/container';
import {
  CHALLENGE_COOKIE,
  SESSION_COOKIE,
  clientIp,
  requireAuth,
  setKnownDeviceCookie,
  setSessionCookie,
  signInClient,
} from '../server/session';
import { flash, redirectWith } from '../server/flash';

// Next checks that a form post comes from this site. Each signed-in action also checks the per-session token.

const str = (f: FormData, k: string): string => {
  const v = f.get(k);
  // A NUL character cannot be stored; drop it here rather than fail in the database.
  return typeof v === 'string' ? v.replaceAll('\u0000', '') : '';
};

/** What was typed, to put back into a refused form. */
const typed = (f: FormData, form: string, ...keys: string[]) => ({
  form,
  values: Object.fromEntries(keys.map((k) => [k, str(f, k).slice(0, 200)])),
});

/** The list the person was looking at. Built only from known parts, never used as an address as it is. */
function listOf(f: FormData, page: '/vehicles' | '/passes'): string {
  const q = new URLSearchParams(str(f, 'list'));
  const keep = new URLSearchParams();
  for (const k of ['q', 'page', 'inactive']) {
    const v = q.get(k);
    if (v) keep.set(k, v);
  }
  return keep.size ? `${page}?${keep}` : page;
}

/** A whole number as typed, or NaN, which every check refuses. An emptied field is not a 0. */
const whole = (f: FormData, k: string): number =>
  /^\d{1,9}$/.test(str(f, k).trim()) ? Number(str(f, k)) : NaN;

/** A form id that must be a uuid; anything else is treated as not found instead of reaching the database. */
function idOf(f: FormData, k: string): string {
  const v = z.string().uuid().safeParse(str(f, k));
  if (!v.success) throw notFound();
  return v.data;
}

/**
 * The person, once their form is known to be from this sign-in. A form from an earlier one is refused with an AppError,
 * so call this where the action turns those into a message (inside `flash`, or in its own try).
 */
async function signedIn(f: FormData, roles?: Parameters<typeof requireAuth>[0]) {
  const auth = await requireAuth(roles);
  services().auth.checkCsrf(auth, str(f, 'csrf'));
  return auth;
}

// ------------------------------------------------------------ signed out

export async function loginAction(f: FormData): Promise<void> {
  const { auth } = services();
  let next = '/';
  try {
    const r = await auth.login({
      email: str(f, 'email'),
      password: str(f, 'password'),
      // On a gate phone the browser's key is part of signing in, so no cookie ever exists that another browser could claim.
      ...(str(f, 'deviceKey')
        ? { deviceKey: str(f, 'deviceKey').trim(), publicKey: str(f, 'publicKey') }
        : {}),
      ...(await signInClient()),
    });
    const c = await cookies();
    if (r.step === 'code') {
      c.set(CHALLENGE_COOKIE, r.challengeId, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 600,
      });
      next = '/login/code';
    } else {
      await setSessionCookie(r.token, r.expiresAt, str(f, 'deviceKey') !== '');
      await setKnownDeviceCookie(r.knownDevice);
    }
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await redirectWith('/login', { e: e.code, ...typed(f, 'login', 'email') });
  }
  redirect(next);
}

export async function codeAction(f: FormData): Promise<void> {
  const c = await cookies();
  const challenge = c.get(CHALLENGE_COOKIE)?.value ?? '';
  try {
    const r = await services().auth.verifyCode({
      challengeId: challenge,
      code: str(f, 'code').replace(/\s/g, ''),
      ...(await signInClient()),
    });
    if (r.step !== 'done') throw invalid('invalid_code');
    c.delete(CHALLENGE_COOKIE);
    await setSessionCookie(r.token, r.expiresAt);
    await setKnownDeviceCookie(r.knownDevice);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await redirectWith('/login/code', { e: e.code });
  }
  redirect('/');
}

export async function forgotAction(f: FormData): Promise<void> {
  await services().auth.requestPasswordReset(str(f, 'email'), await clientIp());
  await redirectWith('/forgot', { ok: 'reset_sent' });
}

export async function resetAction(f: FormData): Promise<void> {
  const token = str(f, 'token');
  const back = `/reset?token=${encodeURIComponent(token)}`;
  if (str(f, 'password') !== str(f, 'again')) await redirectWith(back, { e: 'password_mismatch' });
  await flash(back, async () => {
    await setKnownDeviceCookie(
      await services().auth.resetPassword(token, str(f, 'password'), await signInClient()),
    );
    await redirectWith('/login', { ok: 'password_set' });
  });
}

export async function acceptAction(f: FormData): Promise<void> {
  const token = str(f, 'token');
  const back = `/accept?token=${encodeURIComponent(token)}`;
  if (str(f, 'password') !== str(f, 'again')) await redirectWith(back, { e: 'password_mismatch' });
  await flash(back, async () => {
    await setKnownDeviceCookie(
      await services().auth.acceptInvitation(token, str(f, 'password'), await signInClient()),
    );
    await redirectWith('/login', { ok: 'password_set' });
  });
}

// ------------------------------------------------------------ signed in

export async function logoutAction(f: FormData): Promise<void> {
  // A page from an earlier sign-in must not end this one, and says so.
  await flash('/account', async () => {
    const auth = await signedIn(f);
    await services().auth.logout(auth);
    (await cookies()).delete(SESSION_COOKIE);
    redirect('/login');
  });
}

export async function revokeSessionAction(f: FormData): Promise<void> {
  const which = str(f, 'which');
  await flash('/account', async () => {
    const auth = await signedIn(f);
    await services().auth.revokeSessions(auth, which === 'others' ? 'others' : idOf(f, 'which'));
    return 'revoked';
  });
}

// ------------------------------------------------------------ vehicles

const TYPES = ['CAR', 'TWO_WHEELER', 'OTHER'] as const;

export async function addVehicleAction(f: FormData): Promise<void> {
  const type = TYPES.find((t) => t === str(f, 'vehicleType')) ?? 'CAR';
  await flash(
    '/vehicles',
    async () => {
      const auth = await signedIn(f, ['building_manager', 'company_admin']);
      await services().fleet.addVehicle(auth, {
        plate: str(f, 'plate'),
        ownerName: str(f, 'ownerName') || null,
        vehicleType: type,
        validUntil: str(f, 'validUntil') || null,
        ...(str(f, 'companyId') ? { companyId: str(f, 'companyId') } : {}),
      });
      return 'added';
    },
    typed(f, 'add', 'plate', 'ownerName', 'vehicleType', 'validUntil', 'companyId'),
  );
}

export async function editVehicleAction(f: FormData): Promise<void> {
  const id = idOf(f, 'id');
  const list = listOf(f, '/vehicles');
  let notice: Parameters<typeof redirectWith>[1] = { ok: 'saved' };
  let back = list;
  try {
    const auth = await signedIn(f, ['building_manager', 'company_admin']);
    const type = TYPES.find((t) => t === str(f, 'vehicleType'));
    await services().fleet.updateVehicle(auth, id, {
      ownerName: str(f, 'ownerName') || null,
      ...(type ? { vehicleType: type } : {}),
      validUntil: str(f, 'validUntil') || null,
    });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    notice = { e: problemCode(e), ...typed(f, 'edit', 'ownerName', 'vehicleType', 'validUntil') };
    back = `${list}${list.includes('?') ? '&' : '?'}edit=${id}`;
  }
  await redirectWith(back, notice);
}

export async function deactivateVehicleAction(f: FormData): Promise<void> {
  await flash(listOf(f, '/vehicles'), async () => {
    const auth = await signedIn(f, ['building_manager', 'company_admin']);
    await services().fleet.updateVehicle(auth, idOf(f, 'id'), { active: str(f, 'active') === '1' });
    return 'saved';
  });
}

export interface ImportState {
  error?: string;
  checked?: {
    importId: string;
    accepted: number;
    rejectedCount: number;
    rejected: { line: number; reason: string; plate?: string }[];
  };
  done?: { inserted: number; skipped: number };
}

export async function importCheckAction(_: ImportState, f: FormData): Promise<ImportState> {
  try {
    const auth = await signedIn(f, ['building_manager', 'company_admin']);
    const file = f.get('file');
    let text = str(f, 'text');
    if (file instanceof File && file.size > 0) {
      if (file.size > CSV_MAX_BYTES) return { error: 'csv_too_large' };
      text = await file.text();
    }
    if (!text.trim()) return { error: 'csv_empty' };
    const r = await services().fleet.csvDryRun(auth, {
      text,
      ...(str(f, 'companyId') ? { companyId: str(f, 'companyId') } : {}),
    });
    return {
      checked: {
        importId: r.importId,
        accepted: r.accepted,
        rejectedCount: r.rejectedCount,
        rejected: r.rejected as { line: number; reason: string; plate?: string }[],
      },
    };
  } catch (e) {
    if (e instanceof AppError) return { error: e.code };
    throw e;
  }
}

export async function importCommitAction(_: ImportState, f: FormData): Promise<ImportState> {
  try {
    const auth = await signedIn(f, ['building_manager', 'company_admin']);
    const r = await services().fleet.csvCommit(auth, str(f, 'importId'));
    return { done: r };
  } catch (e) {
    if (e instanceof AppError) return { error: e.code };
    throw e;
  }
}

// ------------------------------------------------------------ companies

export async function addCompanyAction(f: FormData): Promise<void> {
  await flash(
    '/companies',
    async () => {
      const auth = await signedIn(f, ['building_manager']);
      plainInSandbox(auth.sandbox, str(f, 'name'), 'plain_name_only');
      await services().fleet.createCompany(auth, {
        name: str(f, 'name'),
        bayLimit: whole(f, 'bayLimit'),
      });
      return 'added';
    },
    typed(f, 'add', 'name', 'bayLimit'),
  );
}

/**
 * Saves only what was changed on the form, and only over the value the form showed. A page that was open for a while
 * then neither brings back a suspended company nor overwrites what someone else set.
 */
export async function updateCompanyAction(f: FormData): Promise<void> {
  const id = idOf(f, 'id');
  const name = str(f, 'name').trim();
  const changed = [
    ...(name !== str(f, 'wasName') ? ['name'] : []),
    ...(str(f, 'bayLimit') !== str(f, 'wasBayLimit') ? ['bayLimit'] : []),
    ...(str(f, 'status') !== str(f, 'wasStatus') ? ['status'] : []),
  ];
  const status = (k: string): 'ACTIVE' | 'SUSPENDED' =>
    str(f, k) === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
  let to = '/companies';
  let notice: Parameters<typeof redirectWith>[1] = { ok: 'saved' };
  try {
    const auth = await signedIn(f, ['building_manager']);
    if (changed.includes('name') && name) plainInSandbox(auth.sandbox, name, 'plain_name_only');
    const values = (n: string, limit: string, state: string) => ({
      ...(changed.includes('name') ? { name: str(f, n).trim() } : {}),
      ...(changed.includes('bayLimit') ? { bayLimit: whole(f, limit) } : {}),
      ...(changed.includes('status') ? { status: status(state) } : {}),
    });
    if (changed.length > 0)
      await services().fleet.updateCompany(
        auth,
        id,
        values('name', 'bayLimit', 'status'),
        values('wasName', 'wasBayLimit', 'wasStatus'),
      );
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    notice = { e: problemCode(e), ...typed(f, 'edit', ...changed) };
    to = `/companies?edit=${id}`;
  }
  await redirectWith(to, notice);
}

// ------------------------------------------------------------ people and devices

export async function inviteAction(f: FormData): Promise<void> {
  const role = ['building_manager', 'company_admin', 'guard'].find((r) => r === str(f, 'role'));
  await flash(
    '/people',
    async () => {
      const auth = await signedIn(f, ['building_manager']);
      if (auth.sandbox) throw forbidden('invite_in_demo');
      if (!role) throw invalid('invalid_invite');
      await services().auth.invite(auth, {
        email: str(f, 'email'),
        displayName: str(f, 'name'),
        role: role as 'building_manager' | 'company_admin' | 'guard',
        companyId: str(f, 'companyId') || null,
      });
      return 'invited';
    },
    typed(f, 'invite', 'name', 'email', 'role', 'companyId'),
  );
}

export async function setStatusAction(f: FormData): Promise<void> {
  const status = str(f, 'status') === 'DISABLED' ? 'DISABLED' : 'ACTIVE';
  await flash('/people', async () => {
    const auth = await signedIn(f, ['building_manager']);
    await services().auth.setStatus(auth, idOf(f, 'userId'), status);
    return status === 'DISABLED' ? 'disabled' : 'enabled';
  });
}

export async function changeMemberAction(f: FormData): Promise<void> {
  const userId = idOf(f, 'userId');
  let to = '/people';
  let notice: Parameters<typeof redirectWith>[1] = { ok: 'member_changed' };
  try {
    const auth = await signedIn(f, ['building_manager']);
    await services().auth.changeMember(
      auth,
      userId,
      { role: str(f, 'wasRole'), companyId: str(f, 'wasCompanyId') || null },
      { role: str(f, 'role'), companyId: str(f, 'companyId') || null },
    );
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    notice = { e: problemCode(e), ...typed(f, 'member', 'role', 'companyId') };
    to = `/people?edit=${userId}`;
  }
  await redirectWith(to, notice);
}

export async function registerDeviceAction(
  _: { key?: string; error?: string },
  f: FormData,
): Promise<{ key?: string; error?: string }> {
  try {
    const auth = await signedIn(f, ['building_manager']);
    const r = await services().auth.registerDevice(auth, str(f, 'label'));
    return { key: r.key };
  } catch (e) {
    if (e instanceof AppError) return { error: e.code };
    throw e;
  }
}

export async function revokeDeviceAction(f: FormData): Promise<void> {
  await flash('/devices', async () => {
    const auth = await signedIn(f, ['building_manager']);
    await services().auth.revokeDevice(auth, idOf(f, 'id'));
    return 'revoked';
  });
}

// ------------------------------------------------------------ platform admin

export interface PlatformState {
  error?: string;
  /** The invitation link, returned once to the person who made it, and whom it is for. */
  link?: string;
  email?: string;
  /** What was typed into a refused form. */
  values?: Record<string, string>;
}

async function platformForm(
  f: FormData,
  keys: string[],
  run: (auth: Awaited<ReturnType<typeof signedIn>>) => Promise<{ link: string }>,
): Promise<PlatformState> {
  try {
    const auth = await signedIn(f, ['platform_admin']);
    const { link } = await run(auth);
    revalidatePath('/platform');
    return { link, email: str(f, 'email').trim() };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return { error: problemCode(e), values: typed(f, '', ...keys).values };
  }
}

export async function createBuildingAction(_: PlatformState, f: FormData): Promise<PlatformState> {
  const keys = ['organisation', 'building', 'gate', 'managerName', 'email'];
  return platformForm(f, keys, (auth) =>
    services().platform.createBuilding(auth, {
      organisation: str(f, 'organisation'),
      building: str(f, 'building'),
      gate: str(f, 'gate'),
      managerName: str(f, 'managerName'),
      email: str(f, 'email'),
    }),
  );
}

export async function inviteManagerAction(_: PlatformState, f: FormData): Promise<PlatformState> {
  return platformForm(f, ['buildingId', 'managerName', 'email'], (auth) =>
    services().platform.inviteManager(auth, idOf(f, 'buildingId'), {
      managerName: str(f, 'managerName'),
      email: str(f, 'email'),
    }),
  );
}

// ------------------------------------------------------------ building: settings, gates, blocklist, sync issues

export async function saveSettingsAction(f: FormData): Promise<void> {
  await flash(
    '/settings',
    async () => {
      const auth = await signedIn(f, ['building_manager']);
      const n = (k: string) => whole(f, k);
      await services().building.updateSettings(auth, {
        totalBays: n('totalBays'),
        quotaMode: str(f, 'quotaMode'),
        unknownPolicy: str(f, 'unknownPolicy'),
        escalationMinutes: n('escalationMinutes'),
        smsAfterMinutes: n('smsAfterMinutes'),
        hardTimeoutMinutes: n('hardTimeoutMinutes'),
        autoCloseHours: n('autoCloseHours'),
        approvalWindowMinutes: n('approvalWindowMinutes'),
        passDefaultHours: n('passDefaultHours'),
        passDefaultEntries: n('passDefaultEntries'),
        photoRetentionDays: n('photoRetentionDays'),
        eventRetentionMonths: n('eventRetentionMonths'),
      });
      return 'saved';
    },
    typed(
      f,
      'rules',
      'totalBays',
      'quotaMode',
      'unknownPolicy',
      'escalationMinutes',
      'smsAfterMinutes',
      'hardTimeoutMinutes',
      'autoCloseHours',
      'approvalWindowMinutes',
      'passDefaultHours',
      'passDefaultEntries',
      'photoRetentionDays',
      'eventRetentionMonths',
    ),
  );
}

export async function addGateAction(f: FormData): Promise<void> {
  await flash(
    '/settings',
    async () => {
      const auth = await signedIn(f, ['building_manager']);
      await services().building.addGate(auth, str(f, 'name'));
      return 'added';
    },
    typed(f, 'gate', 'name'),
  );
}

export async function renameGateAction(f: FormData): Promise<void> {
  await flash('/settings', async () => {
    const auth = await signedIn(f, ['building_manager']);
    await services().building.renameGate(auth, idOf(f, 'id'), str(f, 'name'));
    return 'saved';
  });
}

export async function addBlockAction(f: FormData): Promise<void> {
  await flash(
    '/blocklist',
    async () => {
      const auth = await signedIn(f, ['building_manager']);
      await services().building.addToBlocklist(auth, {
        plate: str(f, 'plate'),
        reason: str(f, 'reason'),
      });
      return 'added';
    },
    typed(f, 'block', 'plate', 'reason'),
  );
}

export async function removeBlockAction(f: FormData): Promise<void> {
  await flash('/blocklist', async () => {
    const auth = await signedIn(f, ['building_manager']);
    await services().building.removeFromBlocklist(auth, idOf(f, 'id'));
    return 'removed';
  });
}

export async function resolveIssueAction(f: FormData): Promise<void> {
  await flash('/sync', async () => {
    const auth = await signedIn(f, ['building_manager']);
    await services().building.resolveSyncIssue(auth, idOf(f, 'id'));
    return 'resolved';
  });
}

// ------------------------------------------------------------ requests and passes

export async function decideRequestAction(f: FormData): Promise<void> {
  const approve = str(f, 'decision') === 'approve';
  await flash('/requests', async () => {
    const auth = await signedIn(f, ['company_admin', 'building_manager']);
    await services().requests.decide(auth, idOf(f, 'id'), approve);
    return approve ? 'approved' : 'declined';
  });
}

export async function revokeRequestAction(f: FormData): Promise<void> {
  await flash('/requests', async () => {
    const auth = await signedIn(f, ['building_manager']);
    const ok = await services().requests.revoke(auth, idOf(f, 'id'));
    if (!ok) throw new AppError('request_closed', 409);
    return 'revoked';
  });
}

export async function markReadAction(f: FormData): Promise<void> {
  await flash('/inbox', async () => {
    const auth = await signedIn(f, ['company_admin', 'building_manager']);
    await services().requests.markRead(auth, idOf(f, 'id'));
  });
}

/** The public link page. No sign-in: the token in the form is the credential, and it is used up by the answer. */
export async function answerLinkAction(f: FormData): Promise<void> {
  const token = str(f, 'token');
  const lang = str(f, 'lang');
  const back = `/r/${encodeURIComponent(token)}${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`;
  const approve = str(f, 'decision') === 'approve';
  let result: string;
  try {
    result = await services().requests.decideWithToken(token, approve, await clientIp());
  } catch (e) {
    if (e instanceof AppError) result = e.code;
    else throw e;
  }
  const to = `${back}${back.includes('?') ? '&' : '?'}done=${encodeURIComponent(result)}`;
  // The page reads success and most refusals from the request itself. This one it cannot see, so it is carried.
  if (result === 'forbidden') await redirectWith(to, { e: result });
  redirect(to);
}

export async function createPassAction(f: FormData): Promise<void> {
  const companyId = str(f, 'companyId');
  let notice: Parameters<typeof redirectWith>[1];
  try {
    const auth = await signedIn(f, ['company_admin', 'building_manager']);
    // In a demo sandbox a visitor name is plain text, so the link page cannot carry a link or a message (DEMO-9).
    plainInSandbox(auth.sandbox, str(f, 'visitorName'), 'plain_name_only');
    const { timeZone } = await services().passes.formDefaults(auth);
    const r = await services().passes.create(auth, {
      ...passWindow(
        { starts: str(f, 'starts'), hours: str(f, 'hours'), ends: str(f, 'ends') },
        timeZone,
        new Date(),
      ),
      visitorName: str(f, 'visitorName'),
      phone: str(f, 'phone'),
      email: str(f, 'email'),
      plate: str(f, 'plate'),
      maxEntries: whole(f, 'maxEntries'),
      forceNew: str(f, 'forceNew') === '1',
      ...(companyId ? { companyId } : {}),
    });
    notice = r.existing ? { ok: 'existing', ref: r.pass.id } : { ok: 'created', ref: r.id };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    notice = {
      e: problemCode(e),
      ...typed(
        f,
        'pass',
        'companyId',
        'visitorName',
        'plate',
        'email',
        'phone',
        'starts',
        'hours',
        'ends',
        'maxEntries',
        'forceNew',
      ),
    };
  }
  await redirectWith('/passes', notice);
}

export async function revokePassAction(f: FormData): Promise<void> {
  await flash(listOf(f, '/passes'), async () => {
    const auth = await signedIn(f, ['company_admin', 'building_manager']);
    const ok = await services().passes.revoke(auth, idOf(f, 'id'));
    if (!ok) throw new AppError('request_closed', 409);
    return 'revoked';
  });
}

// ------------------------------------------------------------ demo sandbox

/** Switch who the visitor is inside their own sandbox. The sandbox comes from the session, never from the form. */
export async function switchRoleAction(f: FormData): Promise<void> {
  await flash('/account', async () => {
    const auth = await signedIn(f);
    const r = await services().auth.demoSwitch(auth, str(f, 'role'));
    await setSessionCookie(r.token, r.expiresAt);
    redirect('/');
  });
}
