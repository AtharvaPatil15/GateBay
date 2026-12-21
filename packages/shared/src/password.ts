import { hash, verify } from '@node-rs/argon2';

// argon2id with the OWASP minimum profile (19 MiB, 2 passes, 1 lane). The default algorithm is argon2id.
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => hash(password, OPTIONS);

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

// A real hash of a throwaway value, so logging in as an unknown address costs the same time as a wrong password.
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummy ??= hashPassword('not-a-real-password-for-timing');
  await verifyPassword(await dummy, password);
}

export type PasswordCheck =
  { ok: true } | { ok: false; reason: 'too_short' | 'too_long' | 'same_as_email' | 'too_common' };

const COMMON = new Set([
  'password1234',
  '123456789012',
  'qwertyuiop12',
  'iloveyou1234',
  'administrator',
  'letmein12345',
]);

/** Length first (12 to 128), no composition rules. A tiny deny list only; this is not a breach check. */
export function checkPassword(password: string, email: string): PasswordCheck {
  if (password.length < 12) return { ok: false, reason: 'too_short' };
  if (password.length > 128) return { ok: false, reason: 'too_long' };
  if (password.toLowerCase() === email.toLowerCase()) return { ok: false, reason: 'same_as_email' };
  if (COMMON.has(password.toLowerCase())) return { ok: false, reason: 'too_common' };
  return { ok: true };
}
