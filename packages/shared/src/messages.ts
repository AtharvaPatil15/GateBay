/** Message text for requests and passes. One place, used by the web app and the worker. English only for now. */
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

export function passMessage(a: {
  visitor: string;
  company: string;
  building: string;
  link: string;
  validFrom: string;
  validTo: string;
}): Rendered {
  return {
    subject: `Your visitor pass for ${a.building}`,
    text: `Hello ${a.visitor}, ${a.company} has made you a visitor pass for ${a.building}, valid ${a.validFrom} to ${a.validTo}.\nShow this page at the gate: ${a.link}`,
  };
}
