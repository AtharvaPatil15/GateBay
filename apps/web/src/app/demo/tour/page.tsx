import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAuth } from '../../../server/session';
import { DemoPage } from '../DemoPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Tour' };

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
      'As Guard, read sample 07 from a photo (or type 25BH1329TC), then press Check. The answer is Not allowed in yet.',
      'Choose the company it is visiting and press Ask the company. The request now waits.',
      'Open Messages sent. The company was sent a link. Open it and press Approve. (Or press Company admin and approve it under Requests.)',
      'Press Guard, enter the same plate and press Check. The car is now allowed, once.',
    ],
  },
  {
    title: 'A visitor pass',
    steps: [
      'View as Company admin, open Visitor passes and make a pass with a name, a plate and any made-up email address.',
      'Open Messages sent and follow the pass link: this is the page the visitor would see.',
      'As Guard, enter the plate you put on the pass and press Check. The pass lets them in the number of times it allows.',
    ],
  },
  {
    title: 'What the building manager sees',
    steps: [
      'View as Building manager. Overview shows the cars inside, one that has stayed too long and a company using more bays than it has.',
      'Open Gate log for two days of entries and exits, with a blocked plate refused and a car turned away.',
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
        Four things to try, about two minutes each. Everything here is invented, including the cars
        already inside when you arrive.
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
