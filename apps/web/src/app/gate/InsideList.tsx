import { useEffect, useState } from 'react';
import { showPlate } from '../_ui/format';
import type { Lang } from './i18n';
import { say, type Act, type Inside } from './types';
import { clock } from './view';

/** How long "Confirm exit" waits for the second tap, and how long a row stays after the exit. */
const HOLD_MS = 4000;

/** A row whose exit was just recorded. It keeps its place, so the next car does not move under the thumb. */
interface Left {
  row: Inside;
  at: number;
  how: 'sent' | 'saved';
}

export function InsideList(props: {
  lang: Lang;
  timeZone: string;
  busy: boolean;
  inside: Inside[];
  /** Cars inside by the server's count. */
  count: number;
  bays: number;
  refresh: () => void;
  act: Act;
}) {
  const { lang, timeZone, busy, inside, count, bays, refresh, act } = props;
  const L = say(lang);
  /** The plate whose "Check out" was tapped once. */
  const [asking, setAsking] = useState<string | null>(null);
  const [left, setLeft] = useState<Left[]>([]);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(null), HOLD_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  const others = (cur: Left[], plate: string) => cur.filter((x) => x.row.plate !== plate);

  async function checkOut(row: Inside, at: number) {
    if (asking !== row.plate) return setAsking(row.plate);
    setAsking(null);
    const how = await act('OUT', row.plate);
    if (!how) return;
    setLeft((cur) => [...others(cur, row.plate), { row, at, how }]);
    setTimeout(() => setLeft((cur) => others(cur, row.plate)), HOLD_MS);
  }

  // The server's list no longer has a car that left: put its row back where it was until the message has been read.
  const rows: { row: Inside; how?: Left['how'] }[] = inside
    .filter((i) => !left.some((x) => x.row.plate === i.plate))
    .map((row) => ({ row }));
  for (const x of [...left].sort((a, b) => a.at - b.at)) rows.splice(x.at, 0, x);

  return (
    <section className="glist">
      <div className="gl-h">
        <div className="gl-t">
          <h2>{L('insideList')}</h2>
          <p className="gcount" aria-live="polite">
            <span className="gv">{count}</span>
            <span className="gc">
              {L('inside')}
              {bays > 0 ? ` · ${L('ofBays', { n: bays })}` : ''}
            </span>
          </p>
        </div>
        <button className="btn quiet" onClick={() => refresh()}>
          {L('refresh')}
        </button>
      </div>
      {rows.length === 0 ? (
        // Cars are inside but the list is still on its way: do not say that there are none.
        <p className="mut">{count === 0 ? L('insideEmpty') : ''}</p>
      ) : (
        <ul>
          {rows.map(({ row: i, how }, at) => (
            <li key={i.plate}>
              <div>
                <span className="mono">{showPlate(i.plate)}</span>
                <span className="mut">
                  {i.company ?? L('visitor')} ·{' '}
                  <span className="gsince">
                    {L('since', { t: clock(i.since, lang, timeZone) })}
                  </span>
                </span>
              </div>
              {how ? (
                <span className={`gleft ${how}`} role="status">
                  {L(how === 'saved' ? 'offlineSaved' : 'exitRecorded')}
                </span>
              ) : (
                <button
                  className={asking === i.plate ? 'btn primary' : 'btn'}
                  disabled={busy}
                  onClick={() => void checkOut(i, at)}
                >
                  {L(asking === i.plate ? 'confirmExit' : 'checkOut')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
