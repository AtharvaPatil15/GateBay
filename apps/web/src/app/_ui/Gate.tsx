import type { ReactNode } from 'react';

/** Frame for signed-out pages: one narrow card under the demo strip. */
export function Gate({
  title,
  lead,
  children,
}: {
  title: string;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <div className="gate">
      <div className="card">
        <div className="brandline">GateBay</div>
        <h1>{title}</h1>
        {lead ? <p className="lead">{lead}</p> : null}
        {children}
      </div>
    </div>
  );
}
