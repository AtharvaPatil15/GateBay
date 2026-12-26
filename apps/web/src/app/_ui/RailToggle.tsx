'use client';
import { useEffect, useRef, useState } from 'react';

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

/** The phone menu button (820px and below). The stylesheet opens the rail while aria-expanded is true. */
export function MenuButton() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const rail = button.current?.closest('aside');
    if (!open || !rail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element).closest('nav a')) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    rail.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      rail.removeEventListener('click', onClick);
    };
  }, [open]);
  return (
    <button
      ref={button}
      className="menubtn"
      type="button"
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      aria-controls="rail-nav rail-foot"
    >
      <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      </svg>
      Menu
    </button>
  );
}

const set = (el: Element, name: string, value: string) => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};

/**
 * On a phone each table row is stacked and every cell shows its column heading. This copies the heading text to
 * data-label on the cells, so pages do not repeat it. Roles are restated because stacked rows lose table layout.
 */
export function TableLabels() {
  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return;
    const label = () => {
      for (const table of main.querySelectorAll('table')) {
        const heads = [...table.querySelectorAll('thead th')].map((h) => h.textContent ?? '');
        set(table, 'role', 'table');
        for (const g of table.querySelectorAll('thead, tbody')) set(g, 'role', 'rowgroup');
        for (const h of table.querySelectorAll('thead th')) set(h, 'role', 'columnheader');
        for (const row of table.querySelectorAll('tr')) {
          set(row, 'role', 'row');
          let col = 0;
          for (const cell of row.querySelectorAll<HTMLTableCellElement>(':scope > td')) {
            const under = heads.slice(col, col + cell.colSpan);
            col += cell.colSpan;
            set(cell, 'role', 'cell');
            set(cell, 'data-label', under.filter((h) => h !== 'Action').join(', '));
          }
        }
      }
    };
    label();
    const watch = new MutationObserver(label);
    watch.observe(main, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return null;
}
