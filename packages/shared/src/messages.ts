/**
 * Message text for requests. One place, used by the web app and the worker. English only for now. The text about a pass
 * is written by the database (queue_pass_message).
 */
export interface Rendered {
  subject: string;
  text: string;
}

export function requestMessage(
  kind: 'new' | 'escalated',
  a: { plate: string; company: string; purpose: string | null; link: string; building: string },
): Rendered {
  const why = a.purpose ? ` Purpose: ${a.purpose}.` : '';
  const lead =
    kind === 'new'
      ? `A vehicle ${a.plate} is at the gate of ${a.building} for ${a.company}.${why}`
      : `Nobody at ${a.company} has answered yet. Vehicle ${a.plate} is waiting at the gate of ${a.building}.${why}`;
  return {
    subject:
      kind === 'new' ? `Gate approval needed: ${a.plate}` : `Unanswered at the gate: ${a.plate}`,
    text: `${lead}\nOpen this link to approve or decline: ${a.link}\nThe link works once and expires soon.`,
  };
}

export function smsText(r: Rendered, link: string): string {
  return `${r.subject}. ${link}`;
}
