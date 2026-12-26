import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { revokeDeviceAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateText, q1 } from '../_ui/format';
import { RegisterDevice } from './RegisterDevice';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Devices' };

export default async function Devices({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const { timeZone } = await services().directory.me(auth);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const devices = await services().directory.listDevices(auth);
  return (
    <Shell auth={auth} current="devices" title="Devices" sub="Gate tablets that guards sign in on">
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Registered devices">
          {devices.length === 0 ? (
            <p className="empty">No devices yet.</p>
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
                    <th>Name</th>
                    <th>Registered</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="tip l" tabIndex={0} data-tip={d.label}>
                        <span className="c">{d.label}</span>
                      </td>
                      <td className="mono mut">{dateText(d.createdAt, timeZone)}</td>
                      <td>
                        <span className={`st ${d.revokedAt ? 'flag' : 'ok'}`}>
                          <span>{d.revokedAt ? 'Revoked' : 'Active'}</span>
                        </span>
                      </td>
                      <td>
                        {d.revokedAt ? null : (
                          <form action={revokeDeviceAction}>
                            <input type="hidden" name="csrf" value={auth.csrf} />
                            <input type="hidden" name="id" value={d.id} />
                            <button className="btn danger" type="submit">
                              Revoke
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section aria-label="Register a device">
          <div className="sh">
            <h2>Register a device</h2>
          </div>
          <RegisterDevice csrf={auth.csrf} />
        </section>
      </div>
    </Shell>
  );
}
