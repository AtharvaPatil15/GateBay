import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { addCompanyAction, updateCompanyAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { q1 } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Companies' };

export default async function Companies({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'add' ? notice.values : undefined;
  const companies = await services().fleet.listCompanies(auth);
  return (
    <Shell
      auth={auth}
      current="companies"
      title="Companies"
      sub={`${companies.length} in the building`}
    >
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Companies and bay limits">
          <div className="tw">
            <table>
              <colgroup>
                <col />
                <col style={{ width: 96 }} />
                <col style={{ width: 96 }} />
                <col style={{ width: 104 }} />
                <col style={{ width: 136 }} />
                <col style={{ width: 112 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Vehicles</th>
                  <th>Inside now</th>
                  <th>Bay limit</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {companies.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <input
                        className="in"
                        form={`company-${c.id}`}
                        name="name"
                        defaultValue={c.name}
                        required
                        maxLength={80}
                        aria-label={`Name of ${c.name}`}
                      />
                    </td>
                    <td className="mono mut">{c.vehicles}</td>
                    <td className="mono mut">{c.inside}</td>
                    <td colSpan={3} style={{ padding: 0 }}>
                      <form
                        action={updateCompanyAction}
                        id={`company-${c.id}`}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '104px 136px 112px',
                          alignItems: 'center',
                        }}
                      >
                        <input type="hidden" name="csrf" value={auth.csrf} />
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="was" value={c.name} />
                        <input
                          className="in mono"
                          style={{ width: 88 }}
                          name="bayLimit"
                          type="number"
                          min={0}
                          max={100000}
                          defaultValue={c.bayLimit}
                          aria-label={`Bay limit for ${c.name}`}
                        />
                        <select
                          className="in"
                          style={{ width: 120 }}
                          name="status"
                          defaultValue={c.status}
                          aria-label={`Status for ${c.name}`}
                        >
                          <option value="ACTIVE">Active</option>
                          <option value="SUSPENDED">Suspended</option>
                        </select>
                        <span style={{ textAlign: 'right' }}>
                          <button className="btn" type="submit">
                            Save
                          </button>
                        </span>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <p className="mut">
          A bay limit of 0 means every vehicle of that company counts as over the limit.
        </p>
        <section aria-label="Add a company">
          <details className="add" open={typed !== undefined}>
            <summary>Add a company</summary>
            <div className="body">
              <form action={addCompanyAction} className="row" key={typed ? notice!.nonce : 'blank'}>
                <input type="hidden" name="csrf" value={auth.csrf} />
                <div className="field">
                  <label htmlFor="name">Name</label>
                  <input
                    className="in"
                    id="name"
                    name="name"
                    required
                    maxLength={80}
                    defaultValue={typed?.name}
                  />
                </div>
                <div className="field sm">
                  <label htmlFor="bayLimit">Bay limit</label>
                  <input
                    className="in mono"
                    id="bayLimit"
                    name="bayLimit"
                    type="number"
                    min={0}
                    required
                    defaultValue={typed?.bayLimit ?? 10}
                  />
                </div>
                <button className="btn primary wide" type="submit">
                  Add company
                </button>
              </form>
            </div>
          </details>
        </section>
      </div>
    </Shell>
  );
}
