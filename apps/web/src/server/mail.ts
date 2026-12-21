/**
 * Outgoing messages. Only a fake adapter exists: nothing is ever sent (HANDOFF rule 6, ADR-005, ADR-008).
 * Real email and SMS adapters arrive in Stage 3 behind this same interface, and stay off in dev and demo.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export interface OutboxItem extends Mail {
  at: string;
}

export class FakeMailer implements Mailer {
  readonly outbox: OutboxItem[] = [];
  constructor(private readonly echo = false) {}
  async send(mail: Mail): Promise<void> {
    this.outbox.push({ ...mail, at: new Date().toISOString() });
    if (this.outbox.length > 200) this.outbox.shift();
    // Development convenience: the message is synthetic and the link is the only way to continue a flow without email.
    if (this.echo) console.info(`[fake-mail] to=${mail.to} subject=${mail.subject}\n${mail.text}`);
  }
  /** The most recent message to an address, for tests and the development outbox page. */
  last(to: string): OutboxItem | undefined {
    return [...this.outbox].reverse().find((m) => m.to === to);
  }
}

export function createMailer(mode: 'fake', echo: boolean): FakeMailer {
  if (mode !== 'fake') throw new Error('Only the fake mailer exists until Stage 3');
  return new FakeMailer(echo);
}
