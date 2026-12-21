import Link from 'next/link';
import { services } from '../../server/container';
import { requireAuth } from '../../server/session';
import { addVehicleAction, deactivateVehicleAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { TYPE_LABEL, dateText, q1, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';

export default async function Vehicles({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const q = await searchParams;
  const { fleet } = services();
  const search = q1(q.q) ?? '';
  const page = Math.min(Math.max(Math.trunc(Number(q1(q.page))) || 1, 1), 100_000);
  const inactive = q1(q.inactive) === '1';
  const [list, companies] = await Promise.all([
    fleet.listVehicles(auth, { search, page, includeInactive: inactive }),
    fleet.listCompanies(auth),
  ]);
  const manager = auth.role === 'building_manager';
  const pages = Math.max(Math.ceil(list.total / list.pageSize), 1);
  const href = (p: number) =>
    `/vehicles?${new URLSearchParams({ ...(search ? { q: search } : {}), ...(inactive ? { inactive: '1' } : {}), page: String(p) })}`;

  return (
    <Shell
      auth={auth}
      current="vehicles"
      title="Vehicles"
      sub={`${list.total} ${inactive ? 'in total' : 'active'}`}
    >
      <Flash e={q1(q.e)} ok={q1(q.ok)} />
      <form className="searchbar" action="/vehicles" role="search">
        <input
          className="in"
          name="q"
          defaultValue={search}
          placeholder="Plate or owner"
          aria-label="Search by plate or owner"
          maxLength={40}
        />
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: 'var(--t2)' }}>
          <input type="checkbox" name="inactive" value="1" defaultChecked={inactive} /> Show
          inactive
        </label>
        <button className="btn" type="submit">
          Search
        </button>
      </form>

      <div className="page">
        <section aria-label="Registered vehicles">
          {list.rows.length === 0 ? (
            <p className="empty">No vehicles match.</p>
          ) : (
            <div className="tw">
              <table>
                <colgroup>
                  <col style={{ width: 144 }} />
                  <col />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 112 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Plate</th>
                    <th>Owner</th>
                    <th>Type</th>
                    <th>Company</th>
                    <th>Valid until</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((v) => (
                    <tr key={v.id}>
                      <td className="mono">
                        <span className="c">{showPlate(v.plate)}</span>
                      </td>
                      <td
                        className="mut tip"
                        tabIndex={0}
                        data-tip={v.ownerName ?? 'No owner recorded'}
                      >
                        <span className="c">{v.ownerName ?? ''}</span>
                      </td>
                      <td className="mut">{TYPE_LABEL[v.vehicleType] ?? v.vehicleType}</td>
                      <td className="mut tip" tabIndex={0} data-tip={v.company.name}>
                        <span className="c">{v.company.name}</span>
                      </td>
                      <td className="mono mut">{dateText(v.validUntil)}</td>
                      <td>
                        <form action={deactivateVehicleAction}>
                          <input type="hidden" name="csrf" value={auth.csrf} />
                          <input type="hidden" name="id" value={v.id} />
                          <input type="hidden" name="active" value={v.active ? '0' : '1'} />
                          <button className="btn" type="submit">
                            {v.active ? 'Deactivate' : 'Reactivate'}
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 ? (
            <nav className="pager" aria-label="Pages">
              {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? <Link href={href(page + 1)}>Next</Link> : null}
            </nav>
          ) : null}
        </section>

        <section aria-label="Add a vehicle">
          <details className="add">
            <summary>Add a vehicle</summary>
            <div className="body">
              <form action={addVehicleAction} className="row">
                <input type="hidden" name="csrf" value={auth.csrf} />
                <div className="field">
                  <label htmlFor="plate">Plate</label>
                  <input className="in mono" id="plate" name="plate" required maxLength={20} />
                </div>
                <div className="field">
                  <label htmlFor="ownerName">Owner</label>
                  <input className="in" id="ownerName" name="ownerName" maxLength={80} />
                </div>
                <div className="field sm">
                  <label htmlFor="vehicleType">Type</label>
                  <select className="in" id="vehicleType" name="vehicleType" defaultValue="CAR">
                    <option value="CAR">Car</option>
                    <option value="TWO_WHEELER">Two wheeler</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                {manager ? (
                  <div className="field">
                    <label htmlFor="companyId">Company</label>
                    <select className="in" id="companyId" name="companyId" required defaultValue="">
                      <option value="" disabled>
                        Choose
                      </option>
                      {companies.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="field sm">
                  <label htmlFor="validUntil">Valid until</label>
                  <input className="in" id="validUntil" name="validUntil" type="date" />
                </div>
                <button className="btn primary wide" type="submit">
                  Add vehicle
                </button>
              </form>
            </div>
          </details>
          <div style={{ marginTop: 4 }}>
            <Link className="btn wide" href="/vehicles/import">
              Import a CSV file
            </Link>
          </div>
        </section>
      </div>
    </Shell>
  );
}
