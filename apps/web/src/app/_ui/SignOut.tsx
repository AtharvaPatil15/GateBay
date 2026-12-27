'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { logoutAction } from '../actions';
import { wipePhone } from './phone-data';

/** At most this long: signing out matters more than a slow disk, and the sign-in page wipes again. */
const WIPE_MS = 2000;

/**
 * The one way to sign out, on every page. The phone is cleared first and the form sent after it, so the redirect cannot
 * cut the wipe short. Without a network the sign-out cannot reach the server, so nothing is cleared before it: whoever
 * is still signed in keeps their list, and the sign-in page clears it if the sign-out did go through.
 */
export function SignOut({
  csrf,
  className,
  children,
}: {
  csrf: string;
  className?: string;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const ready = useRef(false);
  return (
    <form
      ref={form}
      action={logoutAction}
      onSubmit={(e) => {
        if (ready.current || !navigator.onLine) return;
        e.preventDefault();
        const limit = new Promise((done) => setTimeout(done, WIPE_MS));
        void Promise.race([wipePhone(), limit]).then(() => {
          ready.current = true;
          form.current?.requestSubmit();
          ready.current = false;
        });
      }}
    >
      <input type="hidden" name="csrf" value={csrf} />
      <button type="submit" className={className}>
        {children}
      </button>
    </form>
  );
}

/** On the sign-in page nobody is signed in, however that came about (a session that ended, a revoked phone). */
export function WipeOnLoad() {
  useEffect(() => {
    void wipePhone();
  }, []);
  return null;
}
