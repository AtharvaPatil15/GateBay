import { useEffect, useState } from 'react';
import { call } from './api';
import type { Send } from './send';
import { OPEN, type Req } from './types';

const POLL_MS = 2000;

/** The request the guard is waiting on: remembered on this phone and kept up to date until it is answered. */
export function useOpenRequest(send: Send) {
  const [req, setReq] = useState<Req | null>(null);

  // An open request survives a reload of the page (known issue 31): it is kept on this phone until it is answered
  // or the guard signs out, and the poll below then fetches its real state. A saved one the server no longer knows
  // is dropped.
  const [reqLoaded, setReqLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('gb-req') ?? 'null') as Req | null;
      if (saved && typeof saved.id === 'string' && OPEN.includes(saved.status))
        void call<{ status: Req['status'] }>(send, `/api/requests/${saved.id}`)
          .then((r) => {
            // Answered while the page was away: the next check of that plate finds the answer by itself, so the
            // card is not brought back next to a fresh result.
            if (OPEN.includes(r.status)) setReq({ ...saved, status: r.status });
            else localStorage.removeItem('gb-req');
          })
          .catch((err) => {
            // The server says it does not know the request: forget it. No network: keep it on screen as saved.
            if ((err as { api?: boolean }).api) localStorage.removeItem('gb-req');
            else setReq(saved);
          });
    } catch {
      localStorage.removeItem('gb-req');
    }
    setReqLoaded(true);
  }, [send]);
  useEffect(() => {
    if (!reqLoaded) return;
    if (req && OPEN.includes(req.status)) localStorage.setItem('gb-req', JSON.stringify(req));
    else localStorage.removeItem('gb-req');
  }, [req, reqLoaded]);

  // While a request is open, ask the server for its state every two seconds (FR-17).
  const reqId = req && OPEN.includes(req.status) ? req.id : null;
  useEffect(() => {
    if (!reqId) return;
    const iv = setInterval(() => {
      call<{ status: Req['status'] }>(send, `/api/requests/${reqId}`)
        .then((r) =>
          setReq((cur) => (cur && cur.id === reqId ? { ...cur, status: r.status } : cur)),
        )
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(iv);
  }, [reqId, send]);

  return [req, setReq] as const;
}
