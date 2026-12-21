'use client';
import { useState } from 'react';

/** The sidebar collapse button. The state lives on <html data-rail> and in localStorage (key gb-rail). */
export function RailToggle() {
  const [collapsed, setCollapsed] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.rail === 'c',
  );
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    if (next) document.documentElement.dataset.rail = 'c';
    else delete document.documentElement.dataset.rail;
    try {
      localStorage.setItem('gb-rail', next ? '1' : '0');
    } catch {
      /* private mode: the choice just does not persist */
    }
  };
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  return (
    <button
      className="collapse"
      type="button"
      onClick={toggle}
      aria-expanded={!collapsed}
      aria-controls="rail-nav"
      title={label}
      aria-label={label}
      suppressHydrationWarning
    >
      <svg className="i" viewBox="0 0 16 16">
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="M6 3v10" />
      </svg>
    </button>
  );
}
