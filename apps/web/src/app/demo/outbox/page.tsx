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

const LINK = /https?:\/\/\S+\/(r|p)\/\S+/;

/** The message text with its own link made pressable. Only this app's answer and pass addresses are linked. */
function Body({ text }: { text: string }) {
  const m = LINK.exec(text);
  if (!m) return <>{text}</>;
  const path = new URL(m[0]).pathname;
  return (
    <>
      {text.slice(0, m.index)}
      <a className="link" href={path}>
        {m[0]}
      </a>
      {text.slice(m.index + m[0].length)}
    </>
  );
}

function OpenButton({ text }: { text: string }) {
  const m = LINK.exec(text);
  if (!m) return null;
  return (
    <a className="btn primary wide open" href={new URL(m[0]).pathname}>
      {m[1] === 'r' ? 'Open as the company' : 'Open as the visitor'}
    </a>
  );
}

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
        shown here. Open one to answer as the company, or to see the pass as the visitor.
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
            <Body text={m.body ?? '(no text)'} />
          </pre>
          <OpenButton text={m.body ?? ''} />
        </div>
      ))}
    </DemoPage>
  );
}
