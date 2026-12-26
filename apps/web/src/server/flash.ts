import 'server-only';
import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppError } from '@gatebay/shared';
import { encodeNotice, matchNotice, problemCode, type Notice } from './messages';

const NAME = `${process.env.NODE_ENV === 'production' ? '__Host-' : ''}gb_flash`;

/** Goes to a page and leaves it one message to show. */
export async function redirectWith(back: string, notice: Omit<Notice, 'nonce'>): Promise<never> {
  const nonce = randomUUID();
  (await cookies()).set(NAME, encodeNotice({ nonce, ...notice }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60,
  });
  redirect(`${back}${back.includes('?') ? '&' : '?'}m=${nonce}`);
}

export async function readNotice(m: string | undefined): Promise<Notice | null> {
  return matchNotice((await cookies()).get(NAME)?.value, m);
}

/**
 * Runs a form action and returns to a page that shows the result. A refused form gets back what was typed.
 * Anything that is not an AppError is a bug and is thrown on.
 */
export async function flash(
  back: string,
  fn: () => Promise<string | void>,
  typed?: { form: string; values: Record<string, string> },
): Promise<never> {
  let notice: Omit<Notice, 'nonce'> | null;
  try {
    const ok = await fn();
    notice = ok ? { ok } : null;
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    notice = { e: problemCode(e), ...typed };
  }
  if (!notice) redirect(back);
  return redirectWith(back, notice);
}
