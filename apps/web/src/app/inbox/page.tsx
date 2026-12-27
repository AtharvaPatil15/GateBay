import Link from 'next/link';
import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { markReadAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateTimeText, q1 } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Inbox' };

export default async function Inbox({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const { timeZone } = await services().directory.me(auth);
  const notice = await readNotice(q1((await searchParams).m));
  const list = await services().requests.inbox(auth);
  return (
    <Shell auth={auth} current="inbox" title="Inbox" sub="Messages about requests at the gate">
      <Flash notice={notice} />
      <div className="page">
        {list.length === 0 ? (
          <p className="empty">No messages yet.</p>
        ) : (
          <div className="tw">
            <table>
              <thead>
                <tr>
                  <th>Message</th>
                  <th>Received</th>
                  <th className="c">Action</th>
                </tr>
              </thead>
              <tbody>
                {list.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <strong style={{ fontWeight: m.read ? 400 : 500 }}>{m.subject}</strong>
                      <div className="mut">{m.text}</div>
                    </td>
                    <td className="mono mut">{dateTimeText(m.at, timeZone)}</td>
                    <td className="c">
                      <Link className="btn quiet" href="/requests">
                        Open requests
                      </Link>
                      {!m.read ? (
                        <form action={markReadAction} className="inl">
                          <input type="hidden" name="csrf" value={auth.csrf} />
                          <input type="hidden" name="id" value={m.id} />
                          <button className="btn quiet">Mark read</button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Shell>
  );
}
