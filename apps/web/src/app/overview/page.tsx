import Link from 'next/link';
import { services } from '../../server/container';
import { requireAuth } from '../../server/session';
import { Shell } from '../_ui/Shell';
import { REASON_TEXT, resultView, showPlate, sinceText, timeText } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Overview' };

export default async function Overview() {
  const auth = await requireAuth(['building_manager']);
  const o = await services().building.overview(auth);
  const { timeZone } = await services().directory.me(auth);
  const overstays = o.inside.filter((v) => v.overstay);
  const overLimit = o.companies.filter((c) => c.inside > c.bayLimit);
  const largest = Math.max(...o.companies.map((c) => c.bayLimit), 1);
  const attention = overstays.length + overLimit.length + o.openSyncIssues + o.requestsWaiting;

  return (
    <Shell auth={auth} current="overview" title="Overview" live>
      <dl className="kpis">
        <div className="kpi">
          <dt>Inside now</dt>
          <dd>
            <span className="v">{o.building.inside}</span>
            <span className="c">
              {o.building.totalBays > 0
                ? `of ${o.building.totalBays} bays`
                : 'no building total set'}
            </span>
          </dd>
        </div>
        <div className="kpi">
          <dt>Flagged, last 24 hours</dt>
          <dd>
            <span className="v">{o.flaggedLast24h}</span>
            <span className="c">admitted over a rule</span>
          </dd>
        </div>
        <div className="kpi">
          <dt>Waiting requests</dt>
          <dd>
            <span className="v">{o.requestsWaiting}</span>
            <span className="c">awaiting an answer</span>
          </dd>
        </div>
        <div className="kpi">
          <dt>Sync issues</dt>
          <dd>
            <span className="v">{o.openSyncIssues}</span>
            <span className="c">from gate phones</span>
          </dd>
        </div>
      </dl>

      <div className="grid">
        <section aria-labelledby="h-bays">
          <div className="sh">
            <h2 id="h-bays">Bay occupancy by company</h2>
            <span className="meta">One tick is one bay</span>
          </div>
          {o.companies.length === 0 ? (
            <p className="empty">No companies yet.</p>
          ) : (
            <div className="bays">
              {o.companies.map((c) => {
                const pct = c.bayLimit > 0 ? c.inside / c.bayLimit : 1;
                const free = Math.max(c.bayLimit - c.inside, 0);
                return (
                  <div
                    key={c.id}
                    className={`bay ${c.inside > c.bayLimit ? 'full' : c.inside > 0 && pct >= 0.9 ? 'warn' : ''}`}
                  >
                    <span className="name tip" tabIndex={0} data-tip={c.name}>
                      {c.name}
                    </span>
                    <span
                      className="count tip"
                      tabIndex={0}
                      data-tip={free === 0 ? 'No free bays' : `${free} free`}
                    >
                      <b>{c.inside}</b> of {c.bayLimit}
                    </span>
                    <span className="line">
                      <span
                        className="ticks"
                        role="img"
                        aria-label={`${c.inside} of ${c.bayLimit} bays occupied`}
                        style={{ ['--cap' as string]: Math.round((c.bayLimit / largest) * 100) }}
                      >
                        {Array.from({ length: Math.min(c.bayLimit, 200) }, (_, i) => (
                          <i key={i} className={`t${i < c.inside ? ' on' : ''}`} />
                        ))}
                      </span>
                      {c.inside > c.bayLimit ? (
                        <span className="over">+{c.inside - c.bayLimit}</span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="legend">
            <span>
              <i />
              Occupied
            </span>
            <span>
              <i className="o" />
              Free
            </span>
          </div>
        </section>

        <section className="attn" aria-labelledby="h-att">
          <div className="sh">
            <h2 id="h-att">Needs attention</h2>
            <span className="meta">{attention} open</span>
          </div>
          {attention === 0 ? (
            <p className="empty">Nothing needs attention.</p>
          ) : (
            <div className="tw">
              <table>
                <colgroup>
                  <col />
                  <col style={{ width: 128 }} />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 112 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th>Plate</th>
                    <th>Company</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {overstays.map((v) => (
                    <tr key={v.plate}>
                      <td>
                        <span className="st ask">
                          <span>Overstay, {sinceText(v.since)}</span>
                        </span>
                      </td>
                      <td className="mono">
                        <span className="c">{showPlate(v.plate)}</span>
                      </td>
                      <td className="mut">
                        <span className="c">{v.company ?? 'Visitor'}</span>
                      </td>
                      <td>
                        <Link className="btn" href={`/log?plate=${encodeURIComponent(v.plate)}`}>
                          View log
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {overLimit.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <span className="st deny">
                          <span>
                            Over bay limit, {c.inside} on {c.bayLimit}
                          </span>
                        </span>
                      </td>
                      <td className="mono mut">
                        <span className="c">All</span>
                      </td>
                      <td className="mut">
                        <span className="c">{c.name}</span>
                      </td>
                      <td>
                        <Link className="btn" href="/companies">
                          Companies
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {o.waiting.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <span className="st ask">
                          <span>Waiting for an answer, {sinceText(r.since)}</span>
                        </span>
                      </td>
                      <td className="mono">
                        <span className="c">{showPlate(r.plate)}</span>
                      </td>
                      <td className="mut">
                        <span className="c">{r.company}</span>
                      </td>
                      <td>
                        <Link className="btn" href="/requests">
                          Answer
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {o.openSyncIssues > 0 && (
                    <tr>
                      <td>
                        <span className="st flag">
                          <span>{o.openSyncIssues} sync issues to review</span>
                        </span>
                      </td>
                      <td className="mut">
                        <span className="c">All</span>
                      </td>
                      <td />
                      <td>
                        <Link className="btn" href="/sync">
                          Review
                        </Link>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="wide" aria-labelledby="h-live">
          <div className="sh">
            <h2 id="h-live">Latest gate activity</h2>
            <Link className="link" href="/log">
              Open gate log
            </Link>
          </div>
          {o.recent.length === 0 ? (
            <p className="empty">No gate activity yet.</p>
          ) : (
            <div className="tw">
              <table className="two events">
                <colgroup>
                  <col style={{ width: 104 }} />
                  <col style={{ width: 144 }} />
                  <col style={{ width: 72 }} />
                  <col />
                  <col style={{ width: 144 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Plate</th>
                    <th>Way</th>
                    <th>Reason</th>
                    <th>Decision</th>
                  </tr>
                </thead>
                <tbody>
                  {o.recent.map((e) => {
                    const v = resultView(e.result, e.flagged);
                    return (
                      <tr key={e.id}>
                        <td className="mono mut">{timeText(e.at, timeZone)}</td>
                        <td className="mono first">{showPlate(e.plate)}</td>
                        <td className="mut">{e.direction === 'IN' ? 'In' : 'Out'}</td>
                        <td className="mut">
                          <span className="c">{REASON_TEXT[e.reason] ?? e.reason}</span>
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
        </section>
      </div>
    </Shell>
  );
}
