import { useCallback, useEffect, useRef, useState } from 'react';
import { call, isRefusal } from './api';
import type { Send } from './send';
import { OPEN, type Req } from './types';

const POLL_MS = 2000;
/** Still able to change: waiting for an answer, or approved and not yet used, taken back or run out. */
const FOLLOWED = [...OPEN, 'APPROVED'];

interface Answer {
  status: Exclude<Req['status'], 'RAN_OUT'>;
  used: boolean;
  /** The time an approval lets the vehicle in has passed, by the server's clock. */
  over: boolean;
}

/** The card after the server's latest word: none once the approval is used. */
function after(cur: Req[], id: string, a: Answer): Req[] {
  const req = cur.find((r) => r.id === id);
  if (!req) return cur;
  if (a.status === 'APPROVED' && a.used) return cur.filter((r) => r.id !== id);
  const status = a.status === 'APPROVED' && a.over ? 'RAN_OUT' : a.status;
  return status === req.status ? cur : cur.map((r) => (r.id === id ? { ...r, status } : r));
}

function saved(): Req[] {
  try {
    const list = JSON.parse(localStorage.getItem('gb-req') ?? '[]') as Req | Req[];
    return (Array.isArray(list) ? list : [list]).filter((r) => typeof r?.id === 'string');
  } catch {
    return [];
  }
}

/**
 * The requests the guard has sent and not yet dealt with. They survive a reload of the page (known issue 31): they are
 * kept on this phone until the car is let in or turned away, the card is closed, or the guard signs out.
 * `heard` is told whether the server answered.
 */
export function useRequests(send: Send, heard: (answered: boolean) => void) {
  const [reqs, setReqs] = useState<Req[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setReqs(saved());
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    if (reqs.length > 0) localStorage.setItem('gb-req', JSON.stringify(reqs));
    else localStorage.removeItem('gb-req');
  }, [reqs, loaded]);

  /** Asks the server how one request stands. A request it does not know is forgotten. */
  const refresh = useCallback(
    async (id: string) => {
      try {
        const a = await call<Answer>(send, `/api/requests/${id}`);
        heard(true);
        setReqs((cur) => after(cur, id, a));
      } catch (e) {
        if (!isRefusal(e)) heard(false);
        else if ((e as { status?: number }).status === 404)
          setReqs((cur) => cur.filter((r) => r.id !== id));
      }
    },
    [send, heard],
  );

  // Ask about every card that can still change, every two seconds (FR-17). One round at a time: on a weak signal an
  // answer can take longer than that.
  const followed = reqs
    .filter((r) => FOLLOWED.includes(r.status))
    .map((r) => r.id)
    .join(' ');
  const asking = useRef(false);
  useEffect(() => {
    if (!followed) return;
    const round = async () => {
      if (asking.current) return;
      asking.current = true;
      await Promise.all(followed.split(' ').map(refresh));
      asking.current = false;
    };
    void round();
    const iv = setInterval(() => void round(), POLL_MS);
    return () => clearInterval(iv);
  }, [followed, refresh]);

  return [reqs, setReqs, refresh] as const;
}
