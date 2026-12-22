/** A plate as people read it: MH12AB1234 becomes MH 12 AB 1234. Falls back to the stored text. */
export function showPlate(p: string): string {
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{4})$/.exec(p);
  return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : p;
}
export const TYPE_LABEL: Record<string, string> = {
  CAR: 'Car',
  TWO_WHEELER: 'Two wheeler',
  OTHER: 'Other',
};
export const dateText = (d: Date | string | null): string =>
  d ? new Date(d).toISOString().slice(0, 10) : '';
export const q1 = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

/** The decision column of the design: ok, ask, deny or flag, and the words shown. */
export function resultView(result: string, flagged: boolean): { cls: string; text: string } {
  if (result === 'DENIED') return { cls: 'deny', text: 'Denied' };
  if (result === 'TURNED_AWAY') return { cls: 'ask', text: 'Turned away' };
  if (result === 'AUTO_CLOSED') return { cls: 'flag', text: 'Auto closed' };
  if (flagged || result === 'ALLOWED_FLAGGED') return { cls: 'flag', text: 'Allowed, flagged' };
  return { cls: 'ok', text: 'Allowed' };
}

/** Plain words for the reason codes the gate records. */
export const REASON_TEXT: Record<string, string> = {
  BLOCKLISTED: 'On the blocklist',
  APPROVED_REQUEST: 'Approved request',
  PASS_VALID: 'Visitor pass',
  REG_ACTIVE_OK: 'Registered vehicle',
  REG_OVER_LIMIT_WARN: 'Over the bay limit',
  REG_OVER_LIMIT_ASK: 'Over the bay limit',
  REG_INACTIVE: 'Registration inactive',
  REG_EXPIRED: 'Registration expired',
  UNKNOWN_ASK: 'Unknown vehicle',
  UNKNOWN_FLAG: 'Unknown vehicle, admitted',
  MANUAL_REFUSAL: 'Guard turned it away',
  EXIT: 'Exit',
  AUTO_CLOSE: 'Closed by the system',
};

export const timeText = (d: Date | string): string => new Date(d).toISOString().slice(11, 19);
export const dateTimeText = (d: Date | string): string =>
  new Date(d).toISOString().slice(0, 16).replace('T', ' ');
export function sinceText(d: Date | string, now = new Date()): string {
  const mins = Math.max(Math.floor((now.getTime() - new Date(d).getTime()) / 60_000), 0);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
}
