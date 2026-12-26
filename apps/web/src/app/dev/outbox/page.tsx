import { notFound } from 'next/navigation';
import { services } from '../../../server/container';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Messages sent' };

/** Development only: shows the messages the fake mailer holds, since nothing is ever sent. */
export default function Outbox() {
  if (process.env.NODE_ENV === 'production') notFound();
  const items = [...services().mailer.outbox].reverse();
  return (
    <div className="gate">
      <div className="card" style={{ width: 'min(720px, calc(100% - 32px))' }}>
        <h1>Development outbox</h1>
        <p className="lead">Messages the app would have sent. Nothing leaves this machine.</p>
        {items.length === 0 ? <p className="empty">No messages yet.</p> : null}
        {items.map((m, i) => (
          <div key={i} className="msg">
            <div>
              <b>{m.subject}</b> to {m.to}
            </div>
            <pre style={{ whiteSpace: 'pre-wrap', font: '13px var(--mono)', marginTop: 4 }}>
              {m.text}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}
