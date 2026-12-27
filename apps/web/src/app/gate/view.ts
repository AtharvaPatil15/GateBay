/**
 * What the guard screen says about a checked plate. Pure functions, so the wording rules can be tested without a
 * browser. The rule that matters: without a network the phone has only its saved plate list, so it never says
 * "Allowed" (AC-OFF-7) and always says what it could not check (AC-OFF-8).
 */
import type { Key, Lang } from './i18n';

export interface Lookup {
  plate: string;
  outcome: 'ALLOW' | 'ASK' | 'DENY';
  reason: string;
  flagged: boolean;
  alreadyInside: boolean;
  company: { id: string; name: string } | null;
  usage: { buildingInside: number; totalBays: number };
  /** The time window of the visitor pass that was checked, if one was. `when` is where now falls, by the server's clock. */
  pass?: { validFrom: string; validTo: string; when: 'before' | 'during' | 'after' } | null;
}

export type Tone = 'ok' | 'flag' | 'ask' | 'deny';

/**
 * The stand-in for a server answer when there is no network. The outcome is never ALLOW: the phone cannot decide.
 * `company` is the company name from the saved list, or null when the plate is not in it.
 */
export function offlineLook(
  plate: string,
  company: string | null,
  alreadyInside: boolean,
  usage: Lookup['usage'],
): Lookup {
  return {
    plate,
    outcome: 'ASK',
    reason: company === null ? 'UNKNOWN_ASK' : 'REG_ACTIVE_OK',
    flagged: false,
    alreadyInside,
    company: company === null ? null : { id: '', name: company },
    usage,
  };
}

/**
 * Offline is never green: amber for a saved registration, the "needs a decision" colour for an unknown plate. A car
 * already inside is not an all-clear to let in either, so it is never green; a refused one stays red.
 */
export function resultTone(look: Lookup, offline: boolean): Tone {
  if (look.alreadyInside && look.outcome !== 'DENY') return 'flag';
  if (offline) return look.company ? 'flag' : 'ask';
  if (look.outcome === 'ALLOW') return look.flagged ? 'flag' : 'ok';
  return look.outcome === 'ASK' ? 'ask' : 'deny';
}

export function resultHeadline(look: Lookup, offline: boolean): Key {
  if (look.alreadyInside) return offline ? 'offlineInside' : 'alreadyInside';
  if (offline) return look.company ? 'offlineSavedAs' : 'offlineDecide';
  if (look.outcome === 'ALLOW') return look.flagged ? 'allowedFlagged' : 'allowed';
  return look.outcome === 'ASK' ? 'notYet' : 'refused';
}

/** What the guard is told about the time window of a pass: the reason when it is the wrong time, else the window. */
export function passNote(look: Lookup): Key | null {
  if (!look.pass) return null;
  return { before: 'passStarts', during: 'passWindow', after: 'passEnded' }[look.pass.when] as Key;
}

/** The lines shown under an offline result, in order. */
export function offlineNotes(look: Lookup): Key[] {
  const notes: Key[] = [look.company ? 'offlineRegistered' : 'offlineUnknown', 'offlineNoChecks'];
  if (!look.company && !look.alreadyInside) notes.push('offlineUnknownEntry');
  notes.push('offlineMustLog');
  return notes;
}

/** A moment in the reader's language and a time zone. A zone the browser does not know falls back to India. */
function inZone(
  at: string | Date,
  lang: Lang,
  timeZone: string,
  parts: Intl.DateTimeFormatOptions,
): string {
  // Latin digits in every language: plates and counts are written with them, and Marathi would switch to Devanagari.
  const locale = `${lang}-IN-u-nu-latn`;
  const format = (zone: string) =>
    new Date(at).toLocaleString(locale, { ...parts, timeZone: zone });
  try {
    return format(timeZone);
  } catch {
    return format('Asia/Kolkata');
  }
}

/** A time on the guard screen, in the building's time zone rather than the phone's (AC-ALL-8). */
export const clock = (iso: string, lang: Lang, timeZone: string): string =>
  inZone(iso, lang, timeZone, { hour: '2-digit', minute: '2-digit' });

/** A day and a time, for a pass that can start or end on another day. */
export const dayClock = (at: string | Date, lang: Lang, timeZone: string): string =>
  inZone(at, lang, timeZone, { dateStyle: 'medium', timeStyle: 'short' });
