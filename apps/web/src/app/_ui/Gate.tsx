import type { ReactNode } from 'react';

/** Frame for signed-out pages: one narrow card under the demo strip. */
export function Gate({
  title,
  lead,
  lang,
  children,
}: {
  title: string;
  lead?: string;
  /** The language of the words, when it is not the site's English, so a screen reader reads them right. */
  lang?: string;
  children: ReactNode;
}) {
  return (
    <div className="gate" lang={lang}>
      <div className="card" role="main">
        <div className="brandline">GateBay</div>
        <h1>{title}</h1>
        {lead ? <p className="lead">{lead}</p> : null}
        {children}
      </div>
    </div>
  );
}
