import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { decideRequestAction, revokeRequestAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateTimeText, q1, showPlate, sinceText } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Requests' };

const STATUS: Record<string, { cls: string; text: string }> = {
  PENDING: { cls: 'ask', text: 'Waiting' },
  ESCALATED: { cls: 'deny', text: 'Unanswered, manager told' },
  APPROVED: { cls: 'ok', text: 'Approved' },
  DECLINED: { cls: 'deny', text: 'Declined' },
  EXPIRED: { cls: 'flag', text: 'Expired' },
  CANCELLED: { cls: 'flag', text: 'Cancelled by guard' },
  REVOKED: { cls: 'flag', text: 'Revoked' },
};

export default async function Requests({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const { timeZone } = await services().directory.me(auth);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const all = await services().requests.list(auth);
  // Longest wait first. A new request then joins at the end, so the page updating by itself never puts another
  // vehicle under a button someone is about to press.
  const open = all
    .filter((r) => r.status === 'PENDING' || r.status === 'ESCALATED')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const recent = all.filter((r) => r.status !== 'PENDING' && r.status !== 'ESCALATED');
  const manager = auth.role === 'building_manager';

  return (
    <Shell
      auth={auth}
      current="requests"
      title="Requests"
      sub="Vehicles at the gate that are not registered"
      live
    >
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Waiting for an answer">
          <div className="sh">
            <h2>Waiting for an answer</h2>
            <span className="mut">{open.length} open</span>
          </div>
          {open.length === 0 ? (
            <p className="empty">Nothing is waiting. New requests from the gate appear here.</p>
          ) : (
            <div className="tw">
              <table>
                <thead>
                  <tr>
                    <th>Plate</th>
                    <th>Company</th>
                    <th>Purpose</th>
                    <th>Asked</th>
                    <th>Status</th>
                    <th className="answers">Answer</th>
                  </tr>
                </thead>
                <tbody>
                  {open.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{showPlate(r.plate)}</td>
                      <td>{r.company}</td>
                      <td>{r.purpose ?? <span className="mut">None given</span>}</td>
                      <td className="mut">{sinceText(r.createdAt)}</td>
                      <td>
                        <span className={`st ${STATUS[r.status]!.cls}`}>
                          {STATUS[r.status]!.text}
                        </span>
                      </td>
                      <td className="c">
                        <form action={decideRequestAction} className="inl">
                          <input type="hidden" name="csrf" value={auth.csrf} />
                          <input type="hidden" name="id" value={r.id} />
                          <button className="btn primary" name="decision" value="approve">
                            Approve
                          </button>{' '}
                          <button className="btn" name="decision" value="decline">
                            Decline
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-label="Recent requests">
          <div className="sh">
            <h2>Recent</h2>
          </div>
          {recent.length === 0 ? (
            <p className="empty">No answered requests yet.</p>
          ) : (
            <div className="tw">
              <table>
                <thead>
                  <tr>
                    <th>Plate</th>
                    <th>Company</th>
                    <th>Result</th>
                    <th>Answered</th>
                    <th>Use</th>
                    {manager ? <th className="c">Action</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {recent.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{showPlate(r.plate)}</td>
                      <td>{r.company}</td>
                      <td>
                        <span className={`st ${STATUS[r.status]!.cls}`}>
                          {STATUS[r.status]!.text}
                        </span>
                      </td>
                      <td className="mono mut">
                        {r.decidedAt ? dateTimeText(r.decidedAt, timeZone) : ''}
                      </td>
                      <td className="mut">
                        {r.status === 'APPROVED'
                          ? r.used
                            ? 'Used'
                            : `Valid until ${dateTimeText(r.admitUntil!, timeZone)}`
                          : ''}
                      </td>
                      {manager ? (
                        <td className="c">
                          {r.status === 'APPROVED' && !r.used ? (
                            <form action={revokeRequestAction} className="inl">
                              <input type="hidden" name="csrf" value={auth.csrf} />
                              <input type="hidden" name="id" value={r.id} />
                              <button className="btn danger">Revoke</button>
                            </form>
                          ) : null}
                        </td>
                      ) : null}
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
