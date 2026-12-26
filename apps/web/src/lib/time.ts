// Times as text. Used by the pages and by the services (message texts), so it belongs to neither.

/** A moment as it reads on the clock in a time zone (the building's). An unknown zone falls back to India. */
function clock(d: Date | string, timeZone: string): Record<string, string> {
  const options = {
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  } as const;
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
  } catch {
    f = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'Asia/Kolkata' });
  }
  return Object.fromEntries(f.formatToParts(new Date(d)).map((p) => [p.type, p.value]));
}
/** The calendar day of a moment. A value that is already a day (a "valid until") is returned as it is. */
export function dateText(d: Date | string | null, timeZone: string): string {
  if (!d) return '';
  if (typeof d === 'string' && d.length === 10) return d;
  const c = clock(d, timeZone);
  return `${c.year}-${c.month}-${c.day}`;
}
export function timeText(d: Date | string, timeZone: string): string {
  const c = clock(d, timeZone);
  return `${c.hour}:${c.minute}:${c.second}`;
}
export function dateTimeText(d: Date | string, timeZone: string): string {
  const c = clock(d, timeZone);
  return `${c.year}-${c.month}-${c.day} ${c.hour}:${c.minute}`;
}
export function sinceText(d: Date | string, now = new Date()): string {
  const mins = Math.max(Math.floor((now.getTime() - new Date(d).getTime()) / 60_000), 0);
  if (mins < 1) return 'just now';
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
}
