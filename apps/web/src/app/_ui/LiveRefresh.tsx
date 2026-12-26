'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { LIVE_MS, isIdle, shouldRefresh } from './live';

const TOUCH = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

/**
 * Keeps a page up to date while someone is using it, and says so. `asOf` is when the server made the page, so a new
 * value also means that a form that was sent has been answered.
 */
export function LiveRefresh({ asOf }: { asOf: number }) {
  const router = useRouter();
  const [loading, start] = useTransition();
  const [idle, setIdle] = useState(false);
  const touchedAt = useRef(0);
  const sentAt = useRef<number | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    busy.current = loading;
  }, [loading]);
  useEffect(() => {
    sentAt.current = null;
  }, [asOf]);

  useEffect(() => {
    touchedAt.current = Date.now();
    const tick = () => {
      const state = {
        now: Date.now(),
        visible: document.visibilityState === 'visible',
        touchedAt: touchedAt.current,
        typing: document.activeElement?.matches('input, select, textarea') ?? false,
        sentAt: sentAt.current,
        loading: busy.current,
      };
      setIdle(isIdle(state));
      if (shouldRefresh(state)) start(() => router.refresh());
    };
    const touched = () => {
      const paused = isIdle({ now: Date.now(), touchedAt: touchedAt.current });
      touchedAt.current = Date.now();
      if (paused) tick();
    };
    const sent = () => {
      sentAt.current = Date.now();
    };
    const timer = setInterval(tick, LIVE_MS);
    for (const e of TOUCH) window.addEventListener(e, touched, { capture: true, passive: true });
    window.addEventListener('submit', sent, true);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      for (const e of TOUCH) window.removeEventListener(e, touched, true);
      window.removeEventListener('submit', sent, true);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [router]);

  return (
    <span className="livenote" data-as-of={asOf}>
      <i className={idle ? 'live off' : 'live'} aria-hidden="true" />
      {idle ? 'Updates paused' : 'Live'}
    </span>
  );
}
