import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAuth } from '../../../server/session';
import { DemoPage } from '../DemoPage';

export const dynamic = 'force-dynamic';

const SCENARIOS = [
  {
    title: 'A car the building knows',
    steps: [
      'View as Guard, then press Read from a photo and choose sample 01 (or type KA47K7489).',
      'Check the letters, then press Check. The answer is Allowed: the car is registered.',
      'Press Let in. The count of cars inside goes up by one.',
    ],
  },
  {
    title: 'A car the building does not know',
    steps: [
      'As Guard, read sample 07 from a photo, press Check. The answer is Not allowed in yet.',
      'Choose the company it is visiting and press Ask the company. The request now waits.',
      'Open Messages sent. The company was sent a link. Open it and press Approve.',
      'Back at the gate, press Check again. The car is now allowed, once.',
    ],
  },
  {
    title: 'A visitor pass',
    steps: [
      'View as Company admin, open Visitor passes and make a pass for a visitor.',
      'Open Messages sent and follow the pass link: this is the page the visitor would see.',
      'As Guard, check the visitor\u2019s plate. The pass lets them in the number of times it allows.',
    ],
  },
];

export default async function Tour() {
  const auth = await requireAuth();
  if (!auth.sandbox) notFound();
  return (
    <DemoPage auth={auth}>
      <h1>Tour</h1>
      <p className="lead">
        Three things to try, about two minutes each. Everything here is invented.
      </p>
      {SCENARIOS.map((s, i) => (
        <section key={s.title} style={{ marginTop: 20 }}>
          <h2 style={{ font: '500 15px/24px var(--sans)' }}>
            {i + 1}. {s.title}
          </h2>
          <ol className="steps">
            {s.steps.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
        </section>
      ))}
      <div className="links">
        <Link href="/">Back to the demo</Link>
      </div>
    </DemoPage>
  );
}
