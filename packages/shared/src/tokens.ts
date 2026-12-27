import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** 256 random bits, URL-safe. The raw value goes to the person; only its hash is stored. */
export const newToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const hmac = (secret: string, data: string): string =>
  createHmac('sha256', secret).update(data).digest('hex');

/** The keyed hash stored for a guard device key. The key itself is shown once and never stored. */
export const deviceKeyHmac = (secret: string, key: string): string => hmac(secret, `device:${key}`);

export const newOtpCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const MIN_SECRET = 32;

/** APP_SECRET_PREVIOUS: older secrets, separated by commas, that may still open what they protected. */
export function previousSecrets(raw: string | undefined): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.some((s) => s.length < MIN_SECRET))
    throw new Error(`each secret in APP_SECRET_PREVIOUS must be at least ${MIN_SECRET} characters`);
  return list;
}
