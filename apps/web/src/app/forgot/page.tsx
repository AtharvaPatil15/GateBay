import Link from 'next/link';
import { forgotAction } from '../actions';
import { readNotice } from '../../server/flash';
import { Flash } from '../_ui/Flash';
import { Gate } from '../_ui/Gate';

export const metadata = { title: 'Reset your password' };

export default async function Forgot({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const q = await searchParams;
  const notice = await readNotice(q.m);
  return (
    <Gate
      title="Reset your password"
      lead="Enter your email and we will send a link that works once."
    >
      <Flash notice={notice} />
      <form action={forgotAction}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            className="in"
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            required
          />
        </div>
        <button className="btn primary wide" type="submit">
          Send link
        </button>
      </form>
      <div className="links">
        <Link href="/login">Back to sign in</Link>
      </div>
    </Gate>
  );
}
