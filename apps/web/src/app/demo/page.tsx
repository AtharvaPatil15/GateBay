import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { services } from '../../server/container';
import { currentAuth } from '../../server/session';
import { Gate } from '../_ui/Gate';
import { StartDemo } from './StartDemo';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Try the demo' };

export default async function Demo({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string }>;
}) {
  if (!services().demo.enabled) notFound();
  const auth = await currentAuth();
  if (auth?.sandbox) redirect('/');
  const q = await searchParams;
  const paused = await services().demo.isPaused();
  const contact = services().config.DEMO_CONTACT;
  return (
    <Gate
      title="Try GateBay"
      lead="Gate and parking access for office buildings with many companies. A guard checks a number plate, the company approves the visitor, and the manager sees who is inside."
    >
      {paused ? (
        <p className="msg err" role="status">
          The demo is paused for now. Please try again later.
        </p>
      ) : (
        <StartDemo {...(q.invite ? { invite: q.invite } : {})} />
      )}
      <p className="hint after">
        You get a private building with invented companies, cars and people. It is deleted after you
        leave: within 2 hours if you leave at once, or 24 hours after your last use.
      </p>
      <h2 className="stepsh">What to try</h2>
      <ol className="steps">
        <li>
          You start as the guard. Type a number plate the building does not know, such as
          MH01ZZ4821, and press Check. Choose a company and press Ask the company.
        </li>
        <li>
          Press Company admin at the top. You are now the admin of the company you asked: open
          Requests and approve the car.
        </li>
        <li>Press Guard, check the same plate again and let the car in.</li>
      </ol>
      <div className="links">
        <Link href="/demo/docs">Architecture and docs</Link>
        <Link href="/login">Sign in</Link>
      </div>
      {contact ? <p className="lead">Contact and takedown: {contact}</p> : null}
    </Gate>
  );
}
