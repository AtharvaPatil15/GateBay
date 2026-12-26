import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { inviteAction, setStatusAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { q1 } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'People' };

const ROLE: Record<string, string> = {
  building_manager: 'Building manager',
  company_admin: 'Company admin',
  guard: 'Guard',
  platform_admin: 'Platform admin',
};
const STATUS: Record<string, [string, string]> = {
  ACTIVE: ['ok', 'Active'],
  INVITED: ['ask', 'Invited'],
  DISABLED: ['flag', 'Disabled'],
};

export default async function People({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'invite' ? notice.values : undefined;
  const { directory, fleet } = services();
  const [people, companies] = await Promise.all([
    directory.listPeople(auth),
    fleet.listCompanies(auth),
  ]);
  // Two buttons side by side need a wider column, only while someone is waiting to accept.
  const resend = !auth.sandbox && people.some((p) => p.status === 'INVITED');
  return (
    <Shell auth={auth} current="people" title="People" sub={`${people.length} with access`}>
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="People with access">
          <div className="tw">
            <table>
              <colgroup>
                <col style={{ width: 200 }} />
                <col />
                <col style={{ width: 136 }} />
                <col style={{ width: 160 }} />
                <col style={{ width: 104 }} />
                <col style={{ width: resend ? 232 : 112 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Company</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const [cls, text] = STATUS[p.status] ?? ['flag', p.status];
                  const self = p.userId === auth.userId;
                  return (
                    <tr key={`${p.userId}-${p.role}`}>
                      <td className="tip l" tabIndex={0} data-tip={p.name}>
                        <span className="c">{p.name}</span>
                      </td>
                      <td className="mono mut tip" tabIndex={0} data-tip={p.email}>
                        <span className="c">{p.email}</span>
                      </td>
                      <td>{ROLE[p.role] ?? p.role}</td>
                      <td className="mut tip" tabIndex={0} data-tip={p.company ?? ''}>
                        <span className="c">{p.company ?? ''}</span>
                      </td>
                      <td>
                        <span className={`st ${cls}`}>
                          <span>{text}</span>
                        </span>
                      </td>
                      <td>
                        {/* Another building manager is not theirs to invite, disable or enable: the database refuses it. */}
                        {self || p.role === 'building_manager' ? null : (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: 8,
                              justifyContent: 'end',
                            }}
                          >
                            {p.status === 'INVITED' && !auth.sandbox ? (
                              <form action={inviteAction}>
                                <input type="hidden" name="csrf" value={auth.csrf} />
                                <input type="hidden" name="name" value={p.name} />
                                <input type="hidden" name="email" value={p.email} />
                                <input type="hidden" name="role" value={p.role} />
                                <input type="hidden" name="companyId" value={p.companyId ?? ''} />
                                <button className="btn" type="submit">
                                  Send again
                                </button>
                              </form>
                            ) : null}
                            <form action={setStatusAction}>
                              <input type="hidden" name="csrf" value={auth.csrf} />
                              <input type="hidden" name="userId" value={p.userId} />
                              <input
                                type="hidden"
                                name="status"
                                value={p.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED'}
                              />
                              <button className="btn" type="submit">
                                {p.status === 'DISABLED'
                                  ? 'Enable'
                                  : p.status === 'INVITED'
                                    ? 'Cancel invite'
                                    : 'Disable'}
                              </button>
                            </form>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
        <section aria-label="Invite a person">
          <details className="add" open={typed !== undefined}>
            <summary>Invite a person</summary>
            <div className="body">
              <form action={inviteAction} className="row" key={typed ? notice!.nonce : 'blank'}>
                <input type="hidden" name="csrf" value={auth.csrf} />
                <div className="field">
                  <label htmlFor="name">Name</label>
                  <input
                    className="in"
                    id="name"
                    name="name"
                    required
                    maxLength={100}
                    defaultValue={typed?.name}
                  />
                </div>
                <div className="field">
                  <label htmlFor="email">Email</label>
                  <input
                    className="in"
                    id="email"
                    name="email"
                    type="email"
                    required
                    defaultValue={typed?.email}
                  />
                </div>
                <div className="field sm">
                  <label htmlFor="role">Role</label>
                  <select
                    className="in"
                    id="role"
                    name="role"
                    defaultValue={typed?.role ?? 'guard'}
                  >
                    <option value="guard">Guard</option>
                    <option value="company_admin">Company admin</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="companyId">Company</label>
                  <select
                    className="in"
                    id="companyId"
                    name="companyId"
                    defaultValue={typed?.companyId ?? ''}
                  >
                    <option value="">None (guards)</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button className="btn primary wide" type="submit">
                  Send invitation
                </button>
              </form>
              <p className="mut" style={{ marginTop: 8 }}>
                {auth.sandbox ? 'Invitations are switched off in the demo. ' : ''}
                The person gets a link that works once for 7 days. If it expired or was cancelled,
                invite them again: the new link replaces the old one. To change a role, disable the
                person and invite them again with the new role.
              </p>
            </div>
          </details>
        </section>
      </div>
    </Shell>
  );
}
