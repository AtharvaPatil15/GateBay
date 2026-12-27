import Link from 'next/link';
import { EXPORT_MAX, parseLogFilter } from '../../server/building';
import { services } from '../../server/container';
import { requireAuth } from '../../server/session';
import { Shell } from '../_ui/Shell';
import { REASON_TEXT, dateTimeText, q1, resultView, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Gate log' };

const RESULT_LABEL: Record<string, string> = {
  ALLOWED: 'Allowed',
  ALLOWED_FLAGGED: 'Allowed, flagged',
  DENIED: 'Denied',
  TURNED_AWAY: 'Turned away',
  AUTO_CLOSED: 'Auto closed',
};

export default async function Log({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const { timeZone } = await services().directory.me(auth);
  const raw = await searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, q1(v)]));
  const filter = parseLogFilter(flat);
  const { building, fleet } = services();
  const [page, companies, cut] = await Promise.all([
    building.log(auth, filter),
    fleet.listCompanies(auth),
    building.exportIsCut(auth, filter),
  ]);

  const keep = new URLSearchParams();
  for (const k of ['plate', 'from', 'to', 'company', 'result', 'flagged'] as const) {
    const v = flat[k];
    if (v) keep.set(k, v);
  }
  const exportHref = `/log/export?${keep}`;
  const nextHref = page.next
    ? `/log?${new URLSearchParams([...keep, ['cursor', page.next]])}`
    : null;

  return (
    <Shell
      auth={auth}
      current="log"
      title="Gate log"
      sub="Every entry, exit and refusal, newest first"
    >
      <form className="searchbar" action="/log" role="search">
        <label className="field whole" style={{ margin: 0 }}>
          <span className="hint">Plate</span>
          <input
            className="in mono"
            name="plate"
            defaultValue={flat.plate ?? ''}
            maxLength={20}
            autoComplete="off"
          />
        </label>
        <label className="field" style={{ margin: 0 }}>
          <span className="hint">From</span>
          <input className="in" type="date" name="from" defaultValue={flat.from ?? ''} />
        </label>
        <label className="field" style={{ margin: 0 }}>
          <span className="hint">To</span>
          <input className="in" type="date" name="to" defaultValue={flat.to ?? ''} />
        </label>
        {auth.role === 'building_manager' && (
          <select
            className="in"
            name="company"
            defaultValue={flat.company ?? ''}
            aria-label="Company"
          >
            <option value="">All companies</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <select className="in" name="result" defaultValue={flat.result ?? ''} aria-label="Decision">
          <option value="">All decisions</option>
          {Object.entries(RESULT_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" name="flagged" value="1" defaultChecked={flat.flagged === '1'} />{' '}
          Flagged only
        </label>
        <button className="btn" type="submit">
          Filter
        </button>
        <a className="btn quiet" href={exportHref}>
          Download CSV
        </a>
      </form>

      {cut ? (
        <p className="msg" role="note">
          More than {EXPORT_MAX} events match. The CSV file holds only the newest {EXPORT_MAX}. For
          the rest, choose a shorter date range or another filter, press Filter and download again.
        </p>
      ) : null}

      <div className="page">
        <section aria-label="Gate events">
          {page.rows.length === 0 ? (
            <p className="empty">No events match.</p>
          ) : (
            <div className="tw">
              <table className="two events roomy">
                <colgroup>
                  <col style={{ width: 144 }} />
                  <col style={{ width: auth.role === 'building_manager' ? 168 : 144 }} />
                  <col style={{ width: 48 }} />
                  <col className="co" />
                  <col />
                  <col className="gt" />
                  <col style={{ width: 128 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Plate</th>
                    <th>Way</th>
                    <th>Company</th>
                    <th>Reason</th>
                    <th>Gate</th>
                    <th>Decision</th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((r) => {
                    const v = resultView(r.result, r.flagged);
                    return (
                      <tr key={r.id}>
                        <td className="mono mut">{dateTimeText(r.at, timeZone)}</td>
                        <td className="mono first">
                          {showPlate(r.plate)}
                          {r.photo ? (
                            <>
                              {' '}
                              <Link
                                className="link"
                                href={`/log/photo/${r.id}`}
                                prefetch={false}
                                aria-label={`Photo of ${showPlate(r.plate)}`}
                              >
                                Photo
                              </Link>
                            </>
                          ) : null}
                        </td>
                        <td className="mut">{r.direction === 'IN' ? 'In' : 'Out'}</td>
                        {/* No company says nothing about who it was: a visitor, or a car on the blocklist. */}
                        <td className={r.company ? 'mut' : 'mut none'}>
                          <span className="c">{r.company ?? '\u2014'}</span>
                        </td>
                        <td className="mut">
                          <span className="c">{REASON_TEXT[r.reason] ?? r.reason}</span>
                          {r.sentLater ? <span className="c">{r.sentLater}</span> : null}
                        </td>
                        <td className="mut gatecol">
                          <span className="c">{r.gate}</span>
                        </td>
                        <td>
                          <span className={`st ${v.cls} dec`}>
                            <span>{v.text}</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {nextHref && (
            <nav className="pager" aria-label="Pages">
              <Link className="btn" href={nextHref}>
                Older events
              </Link>
            </nav>
          )}
        </section>
      </div>
    </Shell>
  );
}
