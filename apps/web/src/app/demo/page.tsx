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
      lead="You get a private building with invented companies, cars and people. Nothing you do reaches anyone else, and it is deleted when you stop using it (after 2 hours if you leave at once, up to 24 hours after use)."
    >
      <ul className="steps">
        <li>
          You start as the guard. Type a number plate the building does not know, such as
          MH01ZZ4821, and press Check. Choose a company and press Ask the company.
        </li>
        <li>
          Press Company admin at the top. You are now the admin of the company you asked: open
          Requests and approve the car.
        </li>
        <li>Press Guard, check the same plate again and let the car in.</li>
      </ul>
      {paused ? (
        <p className="msg err" role="status">
          The demo is paused for now. Please try again later.
        </p>
      ) : (
        <StartDemo {...(q.invite ? { invite: q.invite } : {})} />
      )}
      <div className="links">
        <Link href="/demo/docs">Architecture and docs</Link>
        <Link href="/login">Sign in</Link>
      </div>
      {contact ? <p className="lead">Contact and takedown: {contact}</p> : null}
    </Gate>
  );
}
