import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppError } from '@gatebay/shared';
import type { AuthContext, Role } from './auth/types';
import { services } from './container';

// The __Host- prefix makes the browser refuse the cookie unless it is Secure, set for the whole site and has no Domain,
// so a sibling subdomain cannot plant one. It needs https, so it applies to production only.
const PREFIX = process.env.NODE_ENV === 'production' ? '__Host-' : '';
export const SESSION_COOKIE = `${PREFIX}gb_session`;
export const CHALLENGE_COOKIE = `${PREFIX}gb_challenge`;

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const c = await cookies();
  c.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
}

/** The signed-in person, or null. */
export async function currentAuth(): Promise<AuthContext | null> {
  const c = await cookies();
  return services().auth.authenticate(c.get(SESSION_COOKIE)?.value);
}

/** The signed-in person, or a redirect to the sign-in page. Pass roles to limit who may see a page. */
export async function requireAuth(roles?: Role[]): Promise<AuthContext> {
  const a = await currentAuth();
  if (!a) redirect('/login');
  if (roles && !roles.includes(a.role)) redirect('/account');
  return a;
}

/**
 * The address used for rate limits, or undefined when none can be trusted. Forwarding headers are written by the
 * client unless a proxy you control overwrites them, so they are read only when TRUSTED_PROXY=true. With
 * CLIENT_IP_HEADER set, that header is used (the one a CDN or host sets to the real client address); otherwise the
 * last X-Forwarded-For entry, which is the one the proxy added. Without a trusted proxy there is no address: the
 * per-address limits are then skipped (sign-in falls back to one shared ceiling, and the demo to its global cap).
 * That is acceptable on a developer machine; in production a demo is refused at start (see config.ts).
 */
export async function clientIp(): Promise<string | undefined> {
  const cfg = services().config;
  if (cfg.TRUSTED_PROXY !== 'true') return undefined;
  const h = await headers();
  if (cfg.CLIENT_IP_HEADER) return h.get(cfg.CLIENT_IP_HEADER)?.split(',')[0]?.trim() || undefined;
  const parts = (h.get('x-forwarded-for') ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return parts.at(-1);
}

/** Short, plain messages for the error codes the services raise. Unknown codes get a generic line. */
const TEXT: Record<string, string> = {
  invalid_credentials: 'Email or password is not right.',
  too_many_attempts: 'Too many attempts. Wait a few minutes and try again.',
  invalid_code: 'That code is not right.',
  code_expired: 'That code has expired. Sign in again to get a new one.',
  link_invalid: 'This link has expired or was already used.',
  plate_in_use: 'This plate is already registered in the building.',
  plate_invalid_characters: 'The plate has characters that are not A to Z or 0 to 9.',
  plate_too_short: 'The plate is too short.',
  plate_too_long: 'The plate is too long.',
  plate_empty: 'Enter a plate.',
  company_required: 'Choose a company.',
  invalid_vehicle: 'Check the vehicle details.',
  invalid_company: 'Check the company name and bay limit.',
  invalid_invite: 'Check the name and email address.',
  invalid_label: 'Enter a device name of 1 to 60 characters.',
  import_unavailable: 'This check has expired or was already applied. Check the file again.',
  forbidden: 'You are not allowed to do that.',
  csrf: 'The page was out of date. Try again.',
  mfa_required: 'Sign in with an emailed code to use this role.',
  not_found: 'That item was not found.',
  password_mismatch: 'The two passwords are different.',
  csv_too_large: 'That file is larger than 1 MB.',
  csv_too_many_rows: 'That file has more than 2000 rows.',
  email_in_use: 'That email address already has an account.',
  company_suspended: 'This company is suspended. Ask the building manager.',
  request_closed: 'That was already answered or has ended.',
  token_expired: 'This link has expired.',
  invalid_pass: 'Check the visitor name, the plate and the time window.',
  company_unavailable: 'That company is not available.',
  code_unavailable: 'Could not make a code just now. Try again.',
  blocklisted: 'That plate is on the blocklist.',
  already_inside: 'That vehicle is already inside.',
  invalid_settings: 'Check the numbers. The timeout must be longer than the escalation time.',
  invalid_gate_name: 'Enter a gate name of 1 to 60 characters.',
  gate_name_in_use: 'A gate with that name already exists.',
  already_blocked: 'That plate is already on the blocklist.',
  reason_too_long: 'The reason can be at most 200 characters.',
};
export function errorText(code: string | undefined): string | null {
  if (!code) return null;
  if (TEXT[code]) return TEXT[code];
  if (code.startsWith('password_'))
    return 'Choose a password of 12 to 128 characters that is not a common one.';
  return 'Something went wrong. Try again.';
}

/** Fixed success messages, so nothing typed into a URL is ever shown back. */
const OK: Record<string, string> = {
  saved: 'Saved.',
  added: 'Added.',
  imported: 'Imported.',
  invited: 'Invitation sent. In this demo it appears in the development outbox.',
  enabled: 'Person enabled.',
  disabled: 'Person disabled. Their sessions stop working.',
  revoked: 'Revoked.',
  reset_sent: 'If that address has an account, a reset link is on its way.',
  password_set: 'Password set. You can sign in now.',
  removed: 'Removed.',
  resolved: 'Marked as resolved.',
  approved: 'Approved. The guard sees it within seconds.',
  declined: 'Declined.',
  created: 'Pass created.',
};
export function okText(key: string | undefined): string | null {
  return key ? (OK[key] ?? null) : null;
}

/**
 * Runs a form action and returns to a page with ?e=code on a known failure or ?ok=key on success.
 * Anything that is not an AppError is a bug and is thrown on.
 */
export async function flash(back: string, fn: () => Promise<string | void>): Promise<never> {
  let query: string;
  try {
    const ok = await fn();
    query = ok ? `ok=${encodeURIComponent(ok)}` : '';
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    query = `e=${encodeURIComponent(e.code)}`;
  }
  redirect(query ? `${back}${back.includes('?') ? '&' : '?'}${query}` : back);
}
