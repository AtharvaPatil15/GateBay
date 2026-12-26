import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DemoPage } from '../DemoPage';
import { services } from '../../../server/container';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Architecture and docs' };

const DOCS = [
  ['Product requirements', '01-PRD.md', 'What it does, for whom, and how success is checked'],
  ['Architecture', '02-architecture.md', 'Modules, data flow and the decisions behind them'],
  [
    'Data model',
    '03-erd-and-data-dictionary.md',
    'Tables, row level security and the privileged functions',
  ],
  [
    'Security and threat model',
    '05-security-and-threat-model.md',
    'What can go wrong in a public demo, and the controls',
  ],
  ['Test plan', '07-test-plan.md', 'What is tested and the bars set before measuring'],
  [
    'Plate reader accuracy',
    'reader-accuracy.md',
    'The measured result, including the part that missed the bar',
  ],
  ['Decision log', '10-decision-log.md', 'Each decision, why, and what it costs'],
  ['Known issues', 'known-issues.md', 'Open problems, written down instead of hidden'],
];

/** Read-only: where the documentation is. The files live in the repository, so this page lists them, with links when the owner has set the address. */
export default function DemoDocs() {
  if (!services().demo.enabled) notFound();
  const repo = services().config.DEMO_REPO_URL?.replace(/\/+$/, '');
  return (
    <DemoPage>
      <div className="brandline">GateBay</div>
      <h1>Architecture and docs</h1>
      <p className="lead">
        A gate and parking access system for multi-company office buildings. A guard identifies a
        vehicle, the server answers allow, ask or deny, and the visited company decides on unknown
        vehicles through a one-time link.
      </p>
      <ul className="steps">
        <li>
          One Next.js and TypeScript application, one PostgreSQL database, one background worker,
          one optional Python reader.
        </li>
        <li>
          Every building is separated by row level security that the database enforces, and a test
          matrix tries every table as every role.
        </li>
        <li>The decision engine is a small pure module with every branch tested.</li>
        <li>
          Each change in the approval workflow is one conditional update, so two answers cannot both
          win.
        </li>
      </ul>
      <h2 style={{ font: '500 15px/24px var(--sans)', marginTop: 20 }}>
        Documents in the repository (docs folder)
      </h2>
      <dl className="docs">
        {DOCS.map(([t, f, d]) => (
          <div key={f}>
            <dt>
              {repo ? <a href={`${repo}/blob/main/docs/${f}`}>{t}</a> : t}{' '}
              <span className="mono">docs/{f}</span>
            </dt>
            <dd>{d}</dd>
          </div>
        ))}
      </dl>
      <div className="links">
        <Link href="/demo">Start the demo</Link>
        <Link href="/login">Sign in</Link>
      </div>
    </DemoPage>
  );
}
