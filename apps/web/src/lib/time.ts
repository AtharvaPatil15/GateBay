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

/** "sent 3 h later" for an event that reached us more than 15 minutes after it happened, otherwise null. */
export function laterText(happened: Date, received: Date): string | null {
  const late = received.getTime() - happened.getTime();
  if (late <= 15 * 60_000) return null;
  const mins = Math.floor(late / 60_000);
  return `sent ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h`} later`;
}

/** "2027-01-10 09:00 to 18:00", or both days when the end is on another one. */
export function rangeText(from: Date | string, to: Date | string, timeZone: string): string {
  const end = dateTimeText(to, timeZone);
  const sameDay = dateText(new Date(from), timeZone) === end.slice(0, 10);
  return `${dateTimeText(from, timeZone)} to ${sameDay ? end.slice(11) : end}`;
}

/** Offset of a time zone from UTC at an instant, in milliseconds. */
export function zoneOffsetMs(tz: string, atMs: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(new Date(atMs))
      .map((x) => [x.type, Number(x.value)]),
  ) as Record<string, number>;
  return (
    Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) -
    Math.floor(atMs / 1000) * 1000
  );
}

/** A moment for a file: the building's wall clock with its offset, so an hour that happens twice stays two hours. */
export function isoLocal(d: Date, timeZone: string): string {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    zone = 'Asia/Kolkata';
  }
  const offset = zoneOffsetMs(zone, d.getTime()) / 60_000;
  const two = (n: number) => String(Math.trunc(n)).padStart(2, '0');
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${dateText(d, zone)}T${timeText(d, zone)}${sign}${two(abs / 60)}:${two(abs % 60)}`;
}

/**
 * The instant a date and time on the wall names in a time zone, or null when it is not a real date and time.
 * When the clocks go back, an hour happens twice and `pick` says which one is meant. When they go forward, a time that
 * is skipped is counted on from the old time: 02:30 becomes 03:30. An unknown zone falls back to India.
 */
export function zonedInstant(local: string, timeZone: string, pick: 'first' | 'last'): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const wall = Date.parse(`${local}:00Z`);
  // Date.parse accepts 31 February and moves it into March; that is a mistake here, not a date.
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 16) !== local) return null;
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    zone = 'Asia/Kolkata';
  }
  const DAY = 24 * 3600_000;
  const before = wall - zoneOffsetMs(zone, wall - DAY);
  const after = wall - zoneOffsetMs(zone, wall + DAY);
  const real = [before, after].filter((t) => t + zoneOffsetMs(zone, t) === wall);
  if (real.length === 0) return new Date(before);
  return new Date(pick === 'first' ? Math.min(...real) : Math.max(...real));
}
