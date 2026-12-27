import { redirect } from 'next/navigation';
import { services } from '../../server/container';
import { requireAuth } from '../../server/session';
import { Shell } from '../_ui/Shell';
import { dateTimeText } from '../_ui/format';
import { CreateBuilding, InviteManager } from './Forms';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Buildings' };

const STATUS = { ACTIVE: '', INVITED: ' (invited)', DISABLED: ' (disabled)' } as const;

/** For platform admins: which buildings exist and who manages them. It shows nothing from inside a building. */
export default async function Platform() {
  const auth = await requireAuth(['platform_admin']);
  if (!auth.mfaPassed) redirect('/account');
  const { platform, demo } = services();
  const [{ buildings, sandboxes }, { timeZone }, paused] = await Promise.all([
    platform.overview(auth),
    services().directory.me(auth),
    demo.isPaused(),
  ]);
  const count = `${buildings.length} ${buildings.length === 1 ? 'building' : 'buildings'}`;
  return (
    <Shell auth={auth} current="platform" title="Buildings" sub={count}>
      <div className="page">
        <section aria-label="Buildings">
          {buildings.length === 0 ? (
            <p className="empty">No buildings yet. Create the first one below.</p>
          ) : (
            <div className="tw">
              <table>
                <colgroup>
                  <col style={{ width: 200 }} />
                  <col style={{ width: 200 }} />
                  <col />
                  <col style={{ width: 160 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Building</th>
                    <th>Organisation</th>
                    <th>Managers</th>
                    <th>Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  {buildings.map((b) => (
                    <tr key={b.id}>
                      <td style={{ overflowWrap: 'anywhere' }}>{b.name}</td>
                      <td className="mut" style={{ overflowWrap: 'anywhere' }}>
                        {b.organisation}
                      </td>
                      <td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                        {b.managers.map((m) => (
                          <div key={m.email}>
                            {m.name}
                            {STATUS[m.status]} <span className="mono mut">{m.email}</span>
                          </div>
                        ))}
                      </td>
                      <td className="mono mut">
                        {b.lastActivity ? dateTimeText(b.lastActivity, timeZone) : 'None yet'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section aria-label="Create a building">
          <div className="sh">
            <h2>Create a building</h2>
          </div>
          <CreateBuilding csrf={auth.csrf} />
        </section>
        {buildings.length > 0 ? (
          <section aria-label="Invite another manager">
            <div className="sh">
              <h2>Invite another manager</h2>
            </div>
            <InviteManager
              csrf={auth.csrf}
              buildings={buildings.map((b) => ({
                id: b.id,
                label: `${b.name}, ${b.organisation}`,
              }))}
            />
          </section>
        ) : null}
        <section aria-label="Demo">
          <div className="sh">
            <h2>Demo</h2>
          </div>
          <dl className="kv">
            <dt>New demos</dt>
            <dd>{!demo.enabled ? 'Switched off' : paused ? 'Paused' : 'Open'}</dd>
            <dt>Demo buildings</dt>
            <dd>{sandboxes}</dd>
            {demo.enabled ? (
              <>
                <dt>{paused ? 'To open again' : 'To pause'}</dt>
                <dd>
                  On the server, run{' '}
                  <code className="mono">npm run demo:pause -- {paused ? 'off' : 'on'}</code>. This
                  page cannot change it.
                </dd>
              </>
            ) : null}
          </dl>
        </section>
      </div>
    </Shell>
  );
}
