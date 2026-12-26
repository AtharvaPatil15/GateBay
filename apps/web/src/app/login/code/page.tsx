import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { CHALLENGE_COOKIE } from '../../../server/session';
import { codeAction } from '../../actions';
import { readNotice } from '../../../server/flash';
import { Flash } from '../../_ui/Flash';
import { Gate } from '../../_ui/Gate';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Enter your code' };

export default async function CodePage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  if (!(await cookies()).get(CHALLENGE_COOKIE)) redirect('/login');
  const q = await searchParams;
  const notice = await readNotice(q.m);
  return (
    <Gate title="Enter your code" lead="We emailed a 6-digit code. It works for 10 minutes.">
      <Flash notice={notice} />
      <form action={codeAction}>
        <div className="field">
          <label htmlFor="code">Code</label>
          <input
            className="in mono"
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
            autoFocus
          />
        </div>
        <button className="btn primary wide" type="submit">
          Continue
        </button>
      </form>
      <div className="links">
        <Link href="/login">Start again</Link>
      </div>
    </Gate>
  );
}
