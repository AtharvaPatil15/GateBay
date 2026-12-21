import Link from 'next/link';
import { forgotAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Gate } from '../_ui/Gate';

export default async function Forgot({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const q = await searchParams;
  return (
    <Gate
      title="Reset your password"
      lead="Enter your email and we will send a link that works once."
    >
      <Flash ok={q.ok} />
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
