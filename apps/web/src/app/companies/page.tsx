import Link from 'next/link';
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
  const editing = companies.find((c) => c.id === q1(q.edit));
  const edited = notice?.form === 'edit' ? notice.values : undefined;
  return (
    <Shell
      auth={auth}
      current="companies"
      title="Companies"
      sub={`${companies.length} in the building`}
    >
      <Flash notice={notice} />
      <div className="page">
        {editing ? (
          <section aria-label="Edit a company">
            <div className="sh">
              <h2>Edit {editing.name}</h2>
              <Link className="link" href="/companies">
                Cancel
              </Link>
            </div>
            <form
              action={updateCompanyAction}
              className="row"
              key={edited ? notice!.nonce : editing.id}
            >
              <input type="hidden" name="csrf" value={auth.csrf} />
              <input type="hidden" name="id" value={editing.id} />
              {/* What the page showed: only what was changed from it is saved. */}
              <input type="hidden" name="wasName" value={editing.name} />
              <input type="hidden" name="wasBayLimit" value={editing.bayLimit} />
              <input type="hidden" name="wasStatus" value={editing.status} />
              <div className="field">
                <label htmlFor="e-name">Name</label>
                <input
                  className="in"
                  id="e-name"
                  name="name"
                  required
                  maxLength={80}
                  defaultValue={edited?.name ?? editing.name}
                />
              </div>
              <div className="field sm">
                <label htmlFor="e-limit">Bay limit</label>
                <input
                  className="in mono"
                  id="e-limit"
                  name="bayLimit"
                  type="number"
                  min={0}
                  max={100000}
                  required
                  defaultValue={edited?.bayLimit ?? editing.bayLimit}
                />
              </div>
              <div className="field sm">
                <label htmlFor="e-status">Status</label>
                <select
                  className="in"
                  id="e-status"
                  name="status"
                  defaultValue={edited?.status ?? editing.status}
                >
                  <option value="ACTIVE">Active</option>
                  <option value="SUSPENDED">Suspended</option>
                </select>
              </div>
              <button className="btn primary wide" type="submit">
                Save company
              </button>
            </form>
          </section>
        ) : null}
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
        <section aria-label="Companies and bay limits">
          <div className="tw">
            <table>
              <colgroup>
                <col />
                <col style={{ width: 96 }} />
                <col style={{ width: 96 }} />
                <col style={{ width: 96 }} />
                <col style={{ width: 120 }} />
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
                    <td className="tip l" tabIndex={0} data-tip={c.name}>
                      <span className="c">{c.name}</span>
                    </td>
                    <td className="mono mut">{c.vehicles}</td>
                    <td className="mono mut">{c.inside}</td>
                    <td className="mono mut">{c.bayLimit}</td>
                    <td>
                      <span className={`st ${c.status === 'ACTIVE' ? 'ok' : 'flag'}`}>
                        <span>{c.status === 'ACTIVE' ? 'Active' : 'Suspended'}</span>
                      </span>
                    </td>
                    <td>
                      <Link
                        className="btn quiet"
                        href={`/companies?edit=${c.id}`}
                        aria-label={`Edit ${c.name}`}
                      >
                        Edit
                      </Link>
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
      </div>
    </Shell>
  );
}
