import type { Lang } from './i18n';
import { say, type Act, type Inside } from './types';
import { clock } from './view';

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
      {inside.length === 0 ? (
        // Cars are inside but the list is still on its way: do not say that there are none.
        <p className="mut">{count === 0 ? L('insideEmpty') : ''}</p>
      ) : (
        <ul>
          {inside.map((i) => (
            <li key={i.plate}>
              <div>
                <span className="mono">{i.plate}</span>
                <span className="mut">
                  {' '}
                  {i.company ?? L('visitor')} · {L('since', { t: clock(i.since, lang, timeZone) })}
                </span>
              </div>
              <button className="btn" disabled={busy} onClick={() => void act('OUT', i.plate)}>
                {L('checkOut')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
