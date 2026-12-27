import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { KnownDeviceCookie } from './auth/known-device';
import type { Client, RevokedPhone } from './auth/service';
import type { AuthContext, Role } from './auth/types';
import { services } from './container';

// The __Host- prefix makes the browser refuse the cookie unless it is Secure, set for the whole site and has no Domain,
// so a sibling subdomain cannot plant one. It needs https, so it applies to production only.
const PREFIX = process.env.NODE_ENV === 'production' ? '__Host-' : '';
export const SESSION_COOKIE = `${PREFIX}gb_session`;
export const CHALLENGE_COOKIE = `${PREFIX}gb_challenge`;
/** Only changes which sign-in limit is counted (auth/known-device.ts). Signing out leaves it. */
export const KNOWN_DEVICE_COOKIE = `${PREFIX}gb_known`;

/** How long a phone may still hand over saved entries after its device was revoked (known issue 21). */
const HAND_OVER_MS = 72 * 3_600_000;

/**
 * `phone` keeps the cookie past the end of the session, which the server ends all the same: without it a phone that was
 * out of reach for a day could no longer show that its saved entries come from a revoked device.
 */
export async function setSessionCookie(
  token: string,
  expiresAt: Date,
  phone = false,
): Promise<void> {
  const c = await cookies();
  c.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: phone ? new Date(expiresAt.getTime() + HAND_OVER_MS) : expiresAt,
  });
}

export async function setKnownDeviceCookie(k: KnownDeviceCookie): Promise<void> {
  const c = await cookies();
  c.set(KNOWN_DEVICE_COOKIE, k.value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: k.expiresAt,
  });
}

/** What the sign-in service wants to know about the browser. */
export async function signInClient(): Promise<Client> {
  const ip = await clientIp();
  const knownDevice = (await cookies()).get(KNOWN_DEVICE_COOKIE)?.value;
  return { ...(ip ? { ip } : {}), ...(knownDevice ? { knownDevice } : {}) };
}

/** The signed-in person, or null. */
export async function currentAuth(): Promise<AuthContext | null> {
  const c = await cookies();
  return services().auth.authenticate(c.get(SESSION_COOKIE)?.value);
}

/** Asked when there is no signed-in person: a gate phone whose device was just revoked, or null. */
export async function revokedPhone(): Promise<RevokedPhone | null> {
  const c = await cookies();
  return services().auth.revokedPhone(c.get(SESSION_COOKIE)?.value);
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
