import type { ReactNode } from 'react';
import { BLOCKLIST_ICON } from '../_ui/icons';
import type { Tone } from './view';

/** A shape for each tone, so a guard who does not tell the colours apart reads the same answer. */
const ICON: Record<Tone, ReactNode> = {
  ok: <path d="M2.5 8.5l3.5 3.5 7.5-8" />,
  ask: (
    <>
      <path d="M5 5.6a3 3 0 1 1 4.6 2.5C8.5 8.8 8 9.3 8 10.5" />
      <path d="M8 13.5v.1" />
    </>
  ),
  deny: BLOCKLIST_ICON,
  flag: <path d="M8 2.5v7M8 13.5v.1" />,
};

/** The first line of a result or request card. */
export function Headline({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div className="gh">
      <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
        {ICON[tone]}
      </svg>
      <span>{children}</span>
    </div>
  );
}
