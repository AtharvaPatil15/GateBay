import { notFound } from 'next/navigation';
import { services } from '../../../server/container';
import { requireAuth } from '../../../server/session';
import { DemoPage } from '../DemoPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Messages sent' };

const when = (d: Date) =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(d);

/** What the building would have sent. In the demo nothing is sent: this page is where the "emails" and "texts" land. */
export default async function Outbox() {
  const auth = await requireAuth();
  if (!auth.sandbox) notFound();
  const rows = await services().demo.outbox(auth.sessionId);
  return (
    <DemoPage auth={auth}>
      <h1>Messages sent</h1>
      <p className="lead">
        The demo never sends real email or text messages. Each one the building would have sent is
        shown here, with its link. Open a link to answer as the company would.
      </p>
      {rows.length === 0 ? (
        <p className="empty">
          Nothing yet. Ask a company to approve an unknown car at the gate, and the message appears
          here.
        </p>
      ) : null}
      {rows.map((m) => (
        <div key={m.id} className="msg">
          <div>
            <b>
              {m.channel === 'SMS' ? 'Text message' : m.channel === 'EMAIL' ? 'Email' : 'Inbox'}
            </b>
            {m.recipient ? ` to ${m.recipient}` : ''} ·{' '}
            <span className="mono">{when(m.createdAt)}</span>
          </div>
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              font: '13px var(--mono)',
              marginTop: 4,
              overflowWrap: 'anywhere',
            }}
          >
            {m.body ?? '(no text)'}
          </pre>
        </div>
      ))}
    </DemoPage>
  );
}
