import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentAuth } from '../../server/session';
import { loginAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Gate } from '../_ui/Gate';

export const dynamic = 'force-dynamic';

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ e?: string; ok?: string }>;
}) {
  if (await currentAuth()) redirect('/');
  const q = await searchParams;
  return (
    <Gate title="Sign in" lead="Gate and parking access for office buildings">
      <Flash e={q.e} ok={q.ok} />
      <form action={loginAction}>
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
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            className="in"
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        <details>
          <summary>Guard on a gate tablet</summary>
          <div className="field" style={{ marginTop: 8 }}>
            <label htmlFor="deviceKey">Device key</label>
            <input
              className="in"
              id="deviceKey"
              name="deviceKey"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="hint">Given to the gate tablet by the building manager.</span>
          </div>
        </details>
        <button className="btn primary wide" type="submit">
          Sign in
        </button>
      </form>
      <div className="links">
        <Link href="/forgot">Forgot password</Link>
      </div>
    </Gate>
  );
}
