'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isLang, type Lang } from './i18n';
import * as store from './offline';
import { makeSend } from './send';
import { say } from './types';

const TRY_AGAIN_MS = 60_000;

/**
 * What a gate phone shows once the manager has revoked its device. The saved plate list goes at once (PRD FR-13); the
 * entries that never reached the server go to the manager to look at (FR-3), and the guard is told what became of them.
 */
export function RevokedPhone(props: { csrf: string; owner: string }) {
  const { csrf, owner } = props;
  const [lang, setLang] = useState<Lang>('en');
  const [entries, setEntries] = useState({ handed: 0, left: 0 });
  /** One hand-over at a time, or the same entries would be sent and counted twice. */
  const busy = useRef(false);
  const L = say(lang);
  const send = useMemo(
    () => makeSend({ csrf, signed: true, register: false, key: store.proofKey }),
    [csrf],
  );

  useEffect(() => {
    const l = localStorage.getItem('gb-lang');
    if (isLang(l)) {
      setLang(l);
      document.documentElement.lang = l;
    }
    localStorage.removeItem('gb-req');
    const handOver = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        // Someone else's entries are not this session's to give.
        if ((await store.owner()) !== owner) return;
        await store.wipeCache();
        const r = await store.handOver(send);
        setEntries((e) => ({ handed: e.handed + r.handed, left: r.left }));
      } finally {
        busy.current = false;
      }
    };
    void handOver();
    const again = () => void handOver();
    const iv = setInterval(again, TRY_AGAIN_MS);
    window.addEventListener('online', again);
    return () => {
      clearInterval(iv);
      window.removeEventListener('online', again);
    };
  }, [owner, send]);

  return (
    <div className="gapp">
      <section className="gresult deny" role="alert">
        <div className="gh">{L('revokedTitle')}</div>
        <p className="gwhy">{L('revokedNote')}</p>
      </section>
      {entries.handed > 0 ? (
        <p className="gmsg ok" role="status">
          {L('revokedHanded', { n: entries.handed })}
        </p>
      ) : null}
      {entries.left > 0 ? (
        <p className="gmsg err" role="status">
          {L('revokedLeft', { n: entries.left })}
        </p>
      ) : null}
      {/* With a new device key the guard goes on from here: the installed app has no address bar to leave by. */}
      <p>
        <a className="btn big wide" href="/login">
          {L('signIn')}
        </a>
      </p>
    </div>
  );
}
