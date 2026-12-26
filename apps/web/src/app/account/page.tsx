import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { revokeSessionAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateTimeText, q1 } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Account' };

const ROLE: Record<string, string> = {
  building_manager: 'Building manager',
  company_admin: 'Company admin',
  guard: 'Guard',
  platform_admin: 'Platform admin',
};

export default async function Account({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth();
  const { timeZone } = await services().directory.me(auth);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const { auth: authSvc, directory } = services();
  const [sessions, me] = await Promise.all([authSvc.listSessions(auth), directory.me(auth)]);
  return (
    <Shell auth={auth} current="account" title="Account" sub={me.name}>
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Your role">
          <dl className="kv">
            <dt>Role</dt>
            <dd>{ROLE[auth.role]}</dd>
            <dt>Building</dt>
            <dd>{me.building || 'None'}</dd>
            <dt>Second step</dt>
            <dd>{auth.mfaPassed ? 'Done for this sign-in' : 'Not needed for this sign-in'}</dd>
          </dl>
        </section>
        <section aria-label="Signed-in sessions">
          <div className="sh">
            <h2>Where you are signed in</h2>
            {sessions.length > 1 ? (
              <form action={revokeSessionAction}>
                <input type="hidden" name="csrf" value={auth.csrf} />
                <input type="hidden" name="which" value="others" />
                <button className="btn wide" type="submit">
                  Sign out everywhere else
                </button>
              </form>
            ) : null}
          </div>
          <div className="tw">
            <table>
              <colgroup>
                <col />
                <col style={{ width: 160 }} />
                <col style={{ width: 160 }} />
                <col style={{ width: 112 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Started</th>
                  <th>Expires</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.current ? 'This browser' : s.device_id ? 'Gate tablet' : 'Another browser'}
                    </td>
                    <td className="mono mut">{dateTimeText(s.created_at, timeZone)}</td>
                    <td className="mono mut">{dateTimeText(s.expires_at, timeZone)}</td>
                    <td>
                      {s.current ? null : (
                        <form action={revokeSessionAction}>
                          <input type="hidden" name="csrf" value={auth.csrf} />
                          <input type="hidden" name="which" value={s.id} />
                          <button className="btn" type="submit">
                            Sign out
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Shell>
  );
}
