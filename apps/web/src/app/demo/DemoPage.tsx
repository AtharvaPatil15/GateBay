import type { ReactNode } from 'react';
import type { AuthContext } from '../../server/auth/types';
import { DemoBar } from './DemoBar';

/** A scrolling page under the demo strip, with the role switcher across the top when in a sandbox. */
export function DemoPage({ auth, children }: { auth?: AuthContext; children: ReactNode }) {
  return (
    <div className="demopage">
      {auth ? <DemoBar auth={auth} flat /> : null}
      <div className="demoscroll">
        <div className="card" style={{ width: 'min(760px, calc(100% - 32px))' }}>
          {children}
        </div>
      </div>
    </div>
  );
}
