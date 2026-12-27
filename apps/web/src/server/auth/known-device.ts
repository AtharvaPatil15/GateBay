import { randomBytes } from 'node:crypto';
import { hmac, safeEqual } from '@gatebay/shared';

/**
 * The "known device" cookie (OWASP device cookies). A browser that has signed in to an account, or has just reset its
 * password, gets a signed mark for that email. Wrong passwords typed by strangers then cannot lock that browser out:
 * its attempts are counted on the mark, not on the email or the address. It proves nothing else: it opens no session, it
 * is no second step, and the password is still needed.
 *
 * A gate tablet is used by several guards, so the cookie holds up to five marks, newest first. A mark is
 * `expiry.id.passwordTag.signature`. The email is only inside the signature, so the cookie does not say whose it is.
 */
export interface KnownDeviceCookie {
  value: string;
  expiresAt: Date;
}
export interface Mark {
  id: string;
  /** Which password the mark was given for. A new password makes every older mark worthless. */
  passwordTag: string;
}

const DAYS = 90;
const MAX_MARKS = 5;
const MAX_LENGTH = 1000; // five marks are about 700 characters

export class KnownDevices {
  constructor(private readonly secret: string) {}

  passwordTag(id: string, passwordHash: string): string {
    return hmac(this.secret, `known-device-password:${id}:${passwordHash}`).slice(0, 32);
  }

  private marks(cookie: string | undefined): string[] {
    return cookie && cookie.length <= MAX_LENGTH ? cookie.split('~').slice(0, MAX_MARKS) : [];
  }
  private sign(body: string, email: string): string {
    return hmac(this.secret, `known-device:${body}:${email}`);
  }
  private read(mark: string, email: string, now: Date): Mark | null {
    const m = /^((\d{1,16})\.([\w-]{16})\.([0-9a-f]{32}))\.([0-9a-f]{64})$/.exec(mark);
    if (!m || !safeEqual(m[5]!, this.sign(m[1]!, email)) || Number(m[2]) <= now.getTime())
      return null;
    return { id: m[3]!, passwordTag: m[4]! };
  }

  /** The mark this cookie holds for this email, or null. The caller still compares the password tag. */
  find(cookie: string | undefined, email: string, now: Date): Mark | null {
    for (const mark of this.marks(cookie)) {
      const found = this.read(mark, email, now);
      if (found) return found;
    }
    return null;
  }

  /** The cookie with a fresh mark for this email. Marks for other people who use the same browser stay. */
  add(
    cookie: string | undefined,
    email: string,
    passwordHash: string,
    now: Date,
  ): KnownDeviceCookie {
    const expiresAt = new Date(now.getTime() + DAYS * 86_400_000);
    const id = randomBytes(12).toString('base64url');
    const body = `${expiresAt.getTime()}.${id}.${this.passwordTag(id, passwordHash)}`;
    const others = this.marks(cookie).filter((m) => !this.read(m, email, now));
    return {
      value: [`${body}.${this.sign(body, email)}`, ...others].slice(0, MAX_MARKS).join('~'),
      expiresAt,
    };
  }
}
