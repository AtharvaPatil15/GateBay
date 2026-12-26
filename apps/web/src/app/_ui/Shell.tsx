import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AuthContext } from '../../server/auth/types';
import { services } from '../../server/container';
import { logoutAction } from '../actions';
import { DemoBar } from '../demo/DemoBar';
import { LiveRefresh } from './LiveRefresh';
import { MenuButton, RailToggle, TableLabels } from './RailToggle';

const ICONS = {
  overview: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  log: (
    <>
      <path d="M3 3h10M3 6.5h10M3 10h10M3 13.5h6" />
    </>
  ),
  blocklist: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M4.2 11.8l7.6-7.6" />
    </>
  ),
  settings: (
    <>
      <path d="M3 4.5h10M3 8h10M3 11.5h10" />
      <circle cx="6" cy="4.5" r="1.5" />
      <circle cx="10.5" cy="8" r="1.5" />
      <circle cx="5" cy="11.5" r="1.5" />
    </>
  ),
  sync: (
    <>
      <path d="M13.5 6.5A5.5 5.5 0 0 0 3.2 5M2.5 9.5A5.5 5.5 0 0 0 12.8 11" />
      <path d="M3 2.5V5.2h2.7M13 13.5v-2.7h-2.7" />
    </>
  ),
  gate: (
    <>
      <path d="M2 13V5l6-3 6 3v8" />
      <path d="M5.5 13V8.5h5V13" />
    </>
  ),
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
  platform: (
    <>
      <path d="M2.5 14V4.5L8 2v12M8 6.5h5.5V14M1.5 14h13" />
      <path d="M5 7h.5M5 10h.5M10.5 9.5h.5" />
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
  requests: (
    <>
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
      <path d="M5.5 6.5h5" />
    </>
  ),
  passes: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M5 6.5h6M5 9.5h3" />
    </>
  ),
  inbox: (
    <>
      <path d="M2 9l2-5.5h8L14 9v4H2z" />
      <path d="M2 9h3.5l.8 1.5h3.4L10.5 9H14" />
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

type NavItem = { key: Key; href: string; label: string };

/** Groups are separated by a hairline, as in the approved overview design. */
function groups(auth: AuthContext): NavItem[][] {
  const gate = { key: 'log', href: '/log', label: 'Gate log' } as const;
  const requests = { key: 'requests', href: '/requests', label: 'Requests' } as const;
  const onBehalf: NavItem[] = [
    { key: 'passes', href: '/passes', label: 'Visitor passes' },
    { key: 'vehicles', href: '/vehicles', label: 'Vehicles' },
    { key: 'inbox', href: '/inbox', label: 'Inbox' },
  ];
  const account: NavItem = { key: 'account', href: '/account', label: 'Account' };
  if (auth.role === 'guard') return [[{ key: 'gate', href: '/gate', label: 'Gate' }, account]];
  if (auth.role === 'company_admin') return [[gate, requests, ...onBehalf], [account]];
  if (auth.role === 'building_manager')
    return [
      [
        { key: 'overview', href: '/overview', label: 'Overview' },
        gate,
        requests,
        { key: 'companies', href: '/companies', label: 'Companies' },
        { key: 'people', href: '/people', label: 'People' },
      ],
      [
        { key: 'blocklist', href: '/blocklist', label: 'Blocklist' },
        { key: 'devices', href: '/devices', label: 'Devices' },
        { key: 'sync', href: '/sync', label: 'Sync issues' },
        { key: 'settings', href: '/settings', label: 'Settings' },
      ],
      [...onBehalf, account],
    ];
  // A platform admin has no building of their own: nothing inside one is listed, because nothing there would open.
  return [[{ key: 'platform', href: '/platform', label: 'Buildings' }, account]];
}

/** The signed-in frame from the approved overview design: dark rail, one scrolling main. Only pages that exist are listed. */
export async function Shell(props: {
  auth: AuthContext;
  current: Key;
  title: string;
  sub?: string;
  /** The page updates by itself while it is being used. */
  live?: boolean;
  children: ReactNode;
}) {
  const { auth, current } = props;
  const me = await services().directory.me(auth);
  return (
    <>
      <DemoBar auth={auth} flat />
      <div className={auth.sandbox ? 'shell withbar' : 'shell'}>
        <aside className="rail">
          <div className="brand">
            <div className="bt">
              <b>GateBay</b>
              <span>
                {me.building || (auth.role === 'platform_admin' ? 'Platform' : 'No building')}
              </span>
            </div>
            <RailToggle />
            <MenuButton key={current} />
          </div>
          <nav aria-label="Main" id="rail-nav">
            {groups(auth).map((group, gi) => (
              <div className="ngroup" key={gi}>
                {gi > 0 ? <div className="sep" aria-hidden="true" /> : null}
                {group.map((it) => (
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
              </div>
            ))}
          </nav>
          <div className="railfoot" id="rail-foot">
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
            {props.live ? <LiveRefresh asOf={Date.now()} /> : null}
          </header>
          {props.children}
          <TableLabels key={current} />
        </main>
      </div>
    </>
  );
}
