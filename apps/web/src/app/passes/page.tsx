import Link from 'next/link';
import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { createPassAction, revokePassAction } from '../actions';
import { Confirm } from '../_ui/Confirm';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { q1, rangeText, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Visitor passes' };

const TEXT: Record<string, string> = {
  ACTIVE: 'Active',
  USED: 'Used up',
  EXPIRED: 'Expired',
  REVOKED: 'Revoked',
};
const CLS: Record<string, string> = {
  ACTIVE: 'ok',
  USED: 'flag',
  EXPIRED: 'flag',
  REVOKED: 'deny',
};

export default async function Passes({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'pass' ? notice.values : undefined;
  const { passes, fleet } = services();
  const search = (q1(q.q) ?? '').replaceAll('\u0000', '\uFFFD');
  const wanted = Math.min(Math.max(Math.trunc(Number(q1(q.page))) || 1, 1), 100_000);
  // The pass a message is about may be on another page of the list, so it is read by itself.
  const [list, featured, companies] = await Promise.all([
    passes.list(auth, { search, page: wanted }),
    notice?.ref ? passes.get(auth, notice.ref) : null,
    auth.role === 'building_manager' ? fleet.listCompanies(auth) : Promise.resolve([]),
  ]);
  const { hours, entries, timeZone } = await passes.formDefaults(auth);
  const pages = Math.max(Math.ceil(list.total / list.pageSize), 1);
  const at = (page: number) =>
    new URLSearchParams({ ...(search ? { q: search } : {}), page: String(page) }).toString();
  const existing = notice?.ok === 'existing';

  return (
    <Shell
      auth={auth}
      current="passes"
      title="Visitor passes"
      sub="A pass admits one visitor vehicle through the gate with a link, a QR and a six-digit code"
    >
      {featured ? null : <Flash notice={notice} />}
      <div className="page">
        {featured ? (
          <section aria-label="Pass details" className="msg ok">
            <strong>
              {existing
                ? `A pass for ${featured.visitorName} already covers this time. Share it again, or tick “new pass” to make another.`
                : `Pass for ${featured.visitorName} is ready.`}
            </strong>
            <div>
              Code <span className="mono">{featured.code}</span>
            </div>
            <div>
              Link{' '}
              <a className="mono" href={featured.link}>
                {featured.link}
              </a>
            </div>
            <div>
              Valid{' '}
              <span className="mono">
                {rangeText(featured.validFrom, featured.validTo, timeZone)}
              </span>{' '}
              ({timeZone})
            </div>
          </section>
        ) : null}

        <section aria-label="New pass">
          <details className="add" open={(list.total === 0 && !search) || typed !== undefined}>
            <summary>New pass</summary>
            <form className="body" action={createPassAction} key={typed ? notice!.nonce : 'blank'}>
              <input type="hidden" name="csrf" value={auth.csrf} />
              <div className="row cols">
                {auth.role === 'building_manager' ? (
                  <div className="field">
                    <label htmlFor="p-company">Company</label>
                    <select
                      id="p-company"
                      className="in"
                      name="companyId"
                      required
                      defaultValue={typed?.companyId}
                    >
                      {companies.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="p-name">Visitor name</label>
                  <input
                    id="p-name"
                    className="in"
                    name="visitorName"
                    required
                    maxLength={60}
                    defaultValue={typed?.visitorName}
                  />
                </div>
                <div className="field">
                  <label htmlFor="p-plate">Plate (optional)</label>
                  <input
                    id="p-plate"
                    className="in mono"
                    name="plate"
                    defaultValue={typed?.plate}
                    maxLength={20}
                    autoComplete="off"
                  />
                </div>
              </div>
              <div className="row cols">
                <div className="field">
                  <label htmlFor="p-email">Email (optional)</label>
                  <input
                    id="p-email"
                    className="in"
                    name="email"
                    type="email"
                    maxLength={120}
                    defaultValue={typed?.email}
                  />
                </div>
                <div className="field">
                  <label htmlFor="p-phone">Phone (optional)</label>
                  <input
                    id="p-phone"
                    className="in"
                    name="phone"
                    maxLength={20}
                    defaultValue={typed?.phone}
                  />
                </div>
                <div className="field">
                  <label htmlFor="p-entries">Entries</label>
                  <input
                    id="p-entries"
                    className="in"
                    name="maxEntries"
                    type="number"
                    min={1}
                    max={50}
                    required
                    defaultValue={typed?.maxEntries ?? entries}
                  />
                </div>
              </div>
              <div className="row cols">
                <div className="field">
                  <label htmlFor="p-starts">Starts (optional)</label>
                  <input
                    id="p-starts"
                    className="in"
                    name="starts"
                    type="datetime-local"
                    defaultValue={typed?.starts}
                    aria-describedby="p-starts-hint"
                  />
                  <span className="hint" id="p-starts-hint">
                    Building time ({timeZone}). Empty means now. At most 90 days ahead
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="p-hours">Valid for (hours)</label>
                  <input
                    id="p-hours"
                    className="in"
                    name="hours"
                    type="number"
                    min={1}
                    max={744}
                    defaultValue={typed?.hours ?? hours}
                  />
                </div>
                <div className="field">
                  <label htmlFor="p-ends">Or until (optional)</label>
                  <input
                    id="p-ends"
                    className="in"
                    name="ends"
                    type="datetime-local"
                    defaultValue={typed?.ends}
                    aria-describedby="p-ends-hint"
                  />
                  <span className="hint" id="p-ends-hint">
                    Used instead of the hours. At most 31 days after the start
                  </span>
                </div>
              </div>
              <div className="row">
                <label>
                  <input
                    type="checkbox"
                    name="forceNew"
                    value="1"
                    defaultChecked={typed?.forceNew === '1'}
                  />{' '}
                  Make a new pass even if one exists
                </label>
                <button className="btn primary" type="submit">
                  Create pass
                </button>
              </div>
            </form>
          </details>
        </section>

        <section aria-label="Passes">
          <div className="sh">
            <h2>Passes</h2>
            <span className="meta">{list.total} in total, active first</span>
          </div>
          {list.total > 0 || search ? (
            <form className="searchbar inpage" action="/passes" role="search">
              <input
                className="in"
                name="q"
                defaultValue={search}
                placeholder="Visitor or plate"
                aria-label="Search by visitor or plate"
                maxLength={60}
              />
              <button className="btn" type="submit">
                Search
              </button>
            </form>
          ) : null}
          {list.total === 0 ? (
            <p className="empty">{search ? 'No passes match.' : 'No passes yet.'}</p>
          ) : (
            <div className="tw">
              <table className="roomy">
                <colgroup>
                  <col />
                  <col style={{ width: 128 }} />
                  <col style={{ width: 116 }} />
                  <col style={{ width: 164 }} />
                  <col style={{ width: 64 }} />
                  <col style={{ width: 104 }} />
                  <col className="acts" />
                </colgroup>
                <thead>
                  <tr>
                    <th>Visitor</th>
                    <th>Company</th>
                    <th>Plate</th>
                    <th>Valid</th>
                    <th>Entries</th>
                    <th>Status</th>
                    <th className="c">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((p) => (
                    <tr key={p.id}>
                      <td>
                        {p.visitorName}
                        {p.status === 'ACTIVE' ? (
                          <div className="mut mono">Code {p.code}</div>
                        ) : null}
                      </td>
                      <td>{p.company}</td>
                      <td className="mono">
                        {p.plate ? showPlate(p.plate) : <span className="mut">Any</span>}
                      </td>
                      <td className="mono mut">{rangeText(p.validFrom, p.validTo, timeZone)}</td>
                      <td className="mono">
                        {p.entriesUsed} of {p.maxEntries}
                      </td>
                      <td>
                        {p.upcoming ? (
                          <span className="st ask">Starts later</span>
                        ) : (
                          <span className={`st ${CLS[p.status]}`}>{TEXT[p.status]}</span>
                        )}
                      </td>
                      <td className="c">
                        {p.status === 'ACTIVE' ? (
                          <div className="do">
                            <a className="btn quiet" href={p.link}>
                              Open
                            </a>
                            <Confirm
                              label="Revoke"
                              confirm={`Confirm revoking the pass for ${p.visitorName}`}
                              action={revokePassAction}
                              fields={{ csrf: auth.csrf, id: p.id, list: at(list.page) }}
                              danger
                            />
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 ? (
            <nav className="pager" aria-label="Pages">
              {list.page > 1 ? <Link href={`/passes?${at(list.page - 1)}`}>Previous</Link> : null}
              <span>
                Page {list.page} of {pages}
              </span>
              {list.page < pages ? <Link href={`/passes?${at(list.page + 1)}`}>Next</Link> : null}
            </nav>
          ) : null}
        </section>
      </div>
    </Shell>
  );
}
