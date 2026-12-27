import Link from 'next/link';
import { redirect } from 'next/navigation';
import { services } from '../../server/container';
import { currentAuth } from '../../server/session';
import { loginAction } from '../actions';
import { readNotice } from '../../server/flash';
import { Flash } from '../_ui/Flash';
import { Gate } from '../_ui/Gate';
import { WipeOnLoad } from '../_ui/SignOut';
import { BrowserKey } from './BrowserKey';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

export default async function Login({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  if (await currentAuth()) redirect('/');
  const q = await searchParams;
  const notice = await readNotice(q.m);
  return (
    <Gate title="Sign in" lead="Gate and parking access for office buildings">
      <WipeOnLoad />
      <Flash notice={notice} />
      <form action={loginAction}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            className="in"
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            defaultValue={notice?.values?.email}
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
            <BrowserKey />
          </div>
        </details>
        <button className="btn primary wide" type="submit">
          Sign in
        </button>
      </form>
      <div className="links">
        <Link href="/forgot">Forgot password</Link>
        {services().demo.enabled ? <Link href="/demo">Try the demo</Link> : null}
      </div>
    </Gate>
  );
}
