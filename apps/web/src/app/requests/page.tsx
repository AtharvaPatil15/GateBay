import Link from 'next/link';
import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { decideRequestAction, revokeRequestAction } from '../actions';
import { Confirm } from '../_ui/Confirm';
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

const CHANNEL: Record<string, string> = { INBOX: 'Inbox', EMAIL: 'Email', SMS: 'SMS' };
const DELIVERY: Record<string, { cls: string; text: string }> = {
  QUEUED: { cls: 'ask', text: 'Waiting to be sent' },
  SENT: { cls: 'ok', text: 'Sent' },
  DELIVERED: { cls: 'ok', text: 'Delivered' },
  FAILED: { cls: 'deny', text: 'Failed' },
  CANCELLED: { cls: 'flag', text: 'Cancelled, no longer needed' },
  SUPPRESSED_DEMO: { cls: 'flag', text: 'Demo, not really sent' },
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
  const failed = manager ? await services().requests.failedMessages(auth) : new Map();
  const shown = all.find((r) => r.id === q1(q.messages));
  const messages = manager && shown ? await services().requests.messages(auth, shown.id) : null;
  const messagesLink = (r: { id: string; plate: string }) => {
    const n = failed.get(r.id) ?? 0;
    return (
      <Link
        className={`btn ${n ? 'danger' : 'quiet'}`}
        href={`/requests?messages=${r.id}`}
        aria-label={`${n ? `${n} failed` : 'Show'}, messages for ${showPlate(r.plate)}`}
      >
        {n ? `${n} failed` : 'Show'}
      </Link>
    );
  };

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
        {messages ? (
          <section aria-label="Messages about a request">
            <div className="sh">
              <h2>Messages for {showPlate(messages.plate)}</h2>
              <Link className="link" href="/requests">
                Close
              </Link>
            </div>
            {messages.rows.length === 0 ? (
              <p className="empty">No messages were made for this request.</p>
            ) : (
              <div className="tw">
                <table>
                  <thead>
                    <tr>
                      <th>To</th>
                      <th>By</th>
                      <th>What happened</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {messages.rows.map((m) => (
                      <tr key={m.id}>
                        <td>{m.to}</td>
                        <td>{CHANNEL[m.channel]}</td>
                        <td>
                          <span className={`st ${DELIVERY[m.status]!.cls}`}>
                            {DELIVERY[m.status]!.text}
                          </span>
                        </td>
                        <td className="mono mut">{dateTimeText(m.at, timeZone)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : null}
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
                    {manager ? <th>Messages</th> : null}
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
                      {manager ? <td>{messagesLink(r)}</td> : null}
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
                    {manager ? <th>Messages</th> : null}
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
                      {manager ? <td>{messagesLink(r)}</td> : null}
                      {manager ? (
                        <td className="c">
                          {r.status === 'APPROVED' && !r.used ? (
                            <Confirm
                              label="Revoke"
                              confirm={`Confirm revoking the approval for ${showPlate(r.plate)}`}
                              action={revokeRequestAction}
                              fields={{ csrf: auth.csrf, id: r.id }}
                              danger
                            />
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
