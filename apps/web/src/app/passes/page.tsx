import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { createPassAction, revokePassAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateTimeText, q1, showPlate } from '../_ui/format';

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
  const [list, companies] = await Promise.all([
    passes.list(auth),
    auth.role === 'building_manager' ? fleet.listCompanies(auth) : Promise.resolve([]),
  ]);
  const { timeZone } = await services().directory.me(auth);
  const featured = list.find((p) => p.id === notice?.ref);
  const existing = notice?.ok === 'existing';

  return (
    <Shell
      auth={auth}
      current="passes"
      title="Visitor passes"
      sub="A pass admits one visitor vehicle through the gate with a link, a QR and a six-digit code"
    >
      {notice?.ref ? null : <Flash notice={notice} />}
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
          </section>
        ) : null}

        <section aria-label="New pass">
          <details className="add" open={list.length === 0 || typed !== undefined}>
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
                  <label htmlFor="p-hours">Valid for (hours)</label>
                  <input
                    id="p-hours"
                    className="in"
                    name="hours"
                    type="number"
                    min={1}
                    max={72}
                    defaultValue={typed?.hours ?? 4}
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
                    defaultValue={typed?.maxEntries ?? 1}
                  />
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
          </div>
          {list.length === 0 ? (
            <p className="empty">No passes yet.</p>
          ) : (
            <div className="tw">
              <table>
                <thead>
                  <tr>
                    <th>Visitor</th>
                    <th>Company</th>
                    <th>Plate</th>
                    <th>Valid until</th>
                    <th>Entries</th>
                    <th>Status</th>
                    <th className="c">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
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
                      <td className="mono mut">{dateTimeText(p.validTo, timeZone)}</td>
                      <td className="mono">
                        {p.entriesUsed} of {p.maxEntries}
                      </td>
                      <td>
                        <span className={`st ${CLS[p.status]}`}>{TEXT[p.status]}</span>
                      </td>
                      <td className="c">
                        {p.status === 'ACTIVE' ? (
                          <>
                            <a className="btn quiet" href={p.link}>
                              Open
                            </a>
                            <form action={revokePassAction} className="inl">
                              <input type="hidden" name="csrf" value={auth.csrf} />
                              <input type="hidden" name="id" value={p.id} />
                              <button className="btn danger">Revoke</button>
                            </form>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Shell>
  );
}
