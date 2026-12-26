import Link from 'next/link';
import type { AuthContext } from '../../server/auth/types';
import { switchRoleAction } from '../actions';

const ROLES = [
  { role: 'guard', label: 'Guard', short: 'Guard' },
  { role: 'company_admin', label: 'Company admin', short: 'Admin' },
  { role: 'building_manager', label: 'Building manager', short: 'Manager' },
] as const;

/** Shown in a demo sandbox only: switch who you are, and find the tour, the outbox and the docs. */
export function DemoBar({ auth, flat }: { auth: AuthContext; flat?: boolean }) {
  if (!auth.sandbox) return null;
  return (
    <div className={flat ? 'demobar fixed' : 'demobar'}>
      <form action={switchRoleAction} className="roles" aria-label="View the demo as">
        <input type="hidden" name="csrf" value={auth.csrf} />
        <span className="k">View as</span>
        {ROLES.map((r) => (
          <button
            key={r.role}
            name="role"
            value={r.role}
            type="submit"
            aria-label={r.label}
            aria-pressed={auth.role === r.role}
            disabled={auth.role === r.role}
          >
            <span className="long">{r.label}</span>
            <span className="short">{r.short}</span>
          </button>
        ))}
      </form>
      <nav aria-label="Demo" className="dlinks">
        <Link href="/demo/tour">Tour</Link>
        <Link href="/demo/outbox">Messages sent</Link>
        <Link href="/demo/docs">Docs</Link>
      </nav>
    </div>
  );
}
