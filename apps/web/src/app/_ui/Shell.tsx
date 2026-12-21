import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AuthContext } from '../../server/auth/types';
import { services } from '../../server/container';
import { logoutAction } from '../actions';
import { RailToggle } from './RailToggle';

const ICONS = {
  vehicles: (
    <>
      <path d="M2 9l1.2-3.4A1.5 1.5 0 0 1 4.6 4.6h6.8a1.5 1.5 0 0 1 1.4 1l1.2 3.4" />
      <rect x="2" y="9" width="12" height="3.5" rx="1" />
      <path d="M4.5 12.5v1.5M11.5 12.5v1.5" />
    </>
  ),
  companies: (
    <>
      <rect x="3" y="2" width="10" height="12" rx="1" />
      <path d="M6 5h1M9 5h1M6 8h1M9 8h1M7 14v-3h2v3" />
    </>
  ),
  people: (
    <>
      <circle cx="6" cy="5.5" r="2.5" />
      <path d="M1.5 13.5c.4-2.4 2.2-3.6 4.5-3.6s4.1 1.2 4.5 3.6" />
      <path d="M10.5 3.2a2.5 2.5 0 0 1 0 4.6M12 10.2c1.4.5 2.3 1.6 2.5 3.3" />
    </>
  ),
  devices: (
    <>
      <rect x="2" y="3" width="8" height="6" rx="1" />
      <rect x="9" y="7" width="5" height="7" rx="1" />
      <path d="M5 12h2" />
    </>
  ),
  account: (
    <>
      <circle cx="8" cy="5.5" r="2.5" />
      <path d="M3 13.5c.5-2.5 2.6-3.8 5-3.8s4.5 1.3 5 3.8" />
    </>
  ),
};

type Key = keyof typeof ICONS;
const LABEL: Record<AuthContext['role'], string> = {
  platform_admin: 'Platform admin',
  building_manager: 'Building manager',
  company_admin: 'Company admin',
  guard: 'Guard',
};

function items(auth: AuthContext): { key: Key; href: string; label: string }[] {
  const out: { key: Key; href: string; label: string }[] = [];
  if (auth.role === 'building_manager' || auth.role === 'company_admin')
    out.push({ key: 'vehicles', href: '/vehicles', label: 'Vehicles' });
  if (auth.role === 'building_manager') {
    out.push({ key: 'companies', href: '/companies', label: 'Companies' });
    out.push({ key: 'people', href: '/people', label: 'People' });
    out.push({ key: 'devices', href: '/devices', label: 'Devices' });
  }
  out.push({ key: 'account', href: '/account', label: 'Account' });
  return out;
}

/** The signed-in frame from the approved overview design: dark rail, one scrolling main. Only pages that exist are listed. */
export async function Shell(props: {
  auth: AuthContext;
  current: Key;
  title: string;
  sub?: string;
  children: ReactNode;
}) {
  const { auth, current } = props;
  const me = await services().directory.me(auth);
  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand">
          <div className="bt">
            <b>GateBay</b>
            <span>{me.building || 'No building'}</span>
          </div>
          <RailToggle />
        </div>
        <nav aria-label="Main" id="rail-nav">
          {items(auth).map((it) => (
            <Link
              key={it.key}
              href={it.href}
              aria-current={it.key === current ? 'page' : undefined}
              title={it.label}
            >
              <svg className="i" viewBox="0 0 16 16">
                {ICONS[it.key]}
              </svg>
              <span className="l">{it.label}</span>
            </Link>
          ))}
        </nav>
        <div className="railfoot">
          <div className="who">{me.name}</div>
          <div className="role">{LABEL[auth.role]}</div>
          <form action={logoutAction}>
            <input type="hidden" name="csrf" value={auth.csrf} />
            <button type="submit">Sign out</button>
          </form>
        </div>
      </aside>
      <main>
        <header className="top">
          <div className="title">
            <h1>{props.title}</h1>
            {props.sub ? <p className="sub">{props.sub}</p> : null}
          </div>
        </header>
        {props.children}
      </main>
    </div>
  );
}
