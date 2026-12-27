import Link from 'next/link';
import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { addVehicleAction, deactivateVehicleAction, editVehicleAction } from '../actions';
import { Confirm } from '../_ui/Confirm';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { TYPE_LABEL, q1, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Vehicles' };

export default async function Vehicles({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'add' ? notice.values : undefined;
  const { fleet } = services();
  const search = (q1(q.q) ?? '').replaceAll('\u0000', '\uFFFD');
  const page = Math.min(Math.max(Math.trunc(Number(q1(q.page))) || 1, 1), 100_000);
  const inactive = q1(q.inactive) === '1';
  const [list, companies] = await Promise.all([
    fleet.listVehicles(auth, { search, page, includeInactive: inactive }),
    fleet.listCompanies(auth),
  ]);
  const editing = await fleet.getVehicle(auth, q1(q.edit) ?? '');
  const edited = notice?.form === 'edit' ? notice.values : undefined;
  const here = new URLSearchParams({
    ...(search ? { q: search } : {}),
    ...(inactive ? { inactive: '1' } : {}),
    page: String(page),
  }).toString();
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
      <Flash notice={notice} />
      <form className="searchbar" action="/vehicles" role="search">
        <input
          className="in"
          name="q"
          defaultValue={search}
          placeholder="Plate or owner"
          aria-label="Search by plate or owner"
          maxLength={40}
        />
        <label className="check">
          <input type="checkbox" name="inactive" value="1" defaultChecked={inactive} /> Show
          inactive
        </label>
        <button className="btn" type="submit">
          Search
        </button>
      </form>

      <div className="page">
        {editing ? (
          <section aria-label="Edit a vehicle">
            <div className="sh">
              <h2>Edit {showPlate(editing.plate)}</h2>
              <Link className="link" href={`/vehicles?${here}`}>
                Cancel
              </Link>
            </div>
            <form
              action={editVehicleAction}
              className="row"
              key={edited ? notice!.nonce : editing.id}
            >
              <input type="hidden" name="csrf" value={auth.csrf} />
              <input type="hidden" name="id" value={editing.id} />
              <input type="hidden" name="list" value={here} />
              <div className="field">
                <label htmlFor="e-owner">Owner</label>
                <input
                  className="in"
                  id="e-owner"
                  name="ownerName"
                  maxLength={80}
                  defaultValue={edited?.ownerName ?? editing.ownerName ?? ''}
                />
              </div>
              <div className="field sm">
                <label htmlFor="e-type">Type</label>
                <select
                  className="in"
                  id="e-type"
                  name="vehicleType"
                  defaultValue={edited?.vehicleType ?? editing.vehicleType}
                >
                  {Object.entries(TYPE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field sm">
                <label htmlFor="e-until">Valid until</label>
                <input
                  className="in"
                  id="e-until"
                  name="validUntil"
                  type="date"
                  defaultValue={edited?.validUntil ?? editing.validUntil ?? ''}
                />
              </div>
              <button className="btn primary wide" type="submit">
                Save vehicle
              </button>
            </form>
          </section>
        ) : null}
        <section aria-label="Add a vehicle" className="addrow">
          <details className="add" open={typed !== undefined}>
            <summary>Add a vehicle</summary>
            <div className="body">
              <form action={addVehicleAction} className="row" key={typed ? notice!.nonce : 'blank'}>
                <input type="hidden" name="csrf" value={auth.csrf} />
                <div className="field">
                  <label htmlFor="plate">Plate</label>
                  <input
                    className="in mono"
                    id="plate"
                    name="plate"
                    required
                    maxLength={20}
                    defaultValue={typed?.plate}
                  />
                </div>
                <div className="field">
                  <label htmlFor="ownerName">Owner</label>
                  <input
                    className="in"
                    id="ownerName"
                    name="ownerName"
                    maxLength={80}
                    defaultValue={typed?.ownerName}
                  />
                </div>
                <div className="field sm">
                  <label htmlFor="vehicleType">Type</label>
                  <select
                    className="in"
                    id="vehicleType"
                    name="vehicleType"
                    defaultValue={typed?.vehicleType ?? 'CAR'}
                  >
                    <option value="CAR">Car</option>
                    <option value="TWO_WHEELER">Two wheeler</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                {manager ? (
                  <div className="field">
                    <label htmlFor="companyId">Company</label>
                    <select
                      className="in"
                      id="companyId"
                      name="companyId"
                      required
                      defaultValue={typed?.companyId ?? ''}
                    >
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
                  <input
                    className="in"
                    id="validUntil"
                    name="validUntil"
                    type="date"
                    defaultValue={typed?.validUntil}
                  />
                </div>
                <button className="btn primary wide" type="submit">
                  Add vehicle
                </button>
              </form>
            </div>
          </details>
          <Link className="btn wide" href="/vehicles/import">
            Import a CSV file
          </Link>
        </section>
        <section aria-label="Registered vehicles">
          {list.rows.length === 0 ? (
            <p className="empty">No vehicles match.</p>
          ) : (
            <div className="tw">
              <table className="two cars roomy">
                <colgroup>
                  <col style={{ width: 144 }} />
                  <col />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 112 }} />
                  <col className="acts" />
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
                      <td className="mono first">
                        <span className="c">{showPlate(v.plate)}</span>
                      </td>
                      <td
                        className={v.ownerName ? 'mut tip' : 'mut tip none'}
                        tabIndex={0}
                        data-tip={v.ownerName ?? 'No owner recorded'}
                      >
                        <span className="c">{v.ownerName ?? ''}</span>
                      </td>
                      <td className="mut">{TYPE_LABEL[v.vehicleType] ?? v.vehicleType}</td>
                      <td className="mut tip" tabIndex={0} data-tip={v.company.name}>
                        <span className="c">{v.company.name}</span>
                      </td>
                      <td className={v.validUntil ? 'mono mut' : 'none'}>
                        {v.validUntil ? (
                          <>
                            <span className="u">until </span>
                            {v.validUntil}
                          </>
                        ) : null}
                      </td>
                      <td>
                        <div className="do">
                          <Link
                            className="btn quiet"
                            href={`/vehicles?${here}&edit=${v.id}`}
                            aria-label={`Edit ${showPlate(v.plate)}`}
                          >
                            Edit
                          </Link>
                          {v.active ? (
                            <Confirm
                              label="Deactivate"
                              confirm={`Confirm deactivating ${showPlate(v.plate)}`}
                              action={deactivateVehicleAction}
                              fields={{ csrf: auth.csrf, list: here, id: v.id, active: '0' }}
                            />
                          ) : (
                            <form action={deactivateVehicleAction}>
                              <input type="hidden" name="list" value={here} />
                              <input type="hidden" name="csrf" value={auth.csrf} />
                              <input type="hidden" name="id" value={v.id} />
                              <input type="hidden" name="active" value="1" />
                              <button className="btn" type="submit">
                                Reactivate
                              </button>
                            </form>
                          )}
                        </div>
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
      </div>
    </Shell>
  );
}
