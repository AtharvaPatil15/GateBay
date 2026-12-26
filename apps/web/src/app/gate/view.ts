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

/** Offline is never green: amber for a saved registration, the "needs a decision" colour for an unknown plate. */
export function resultTone(look: Lookup, offline: boolean): Tone {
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

/** The lines shown under an offline result, in order. */
export function offlineNotes(look: Lookup): Key[] {
  const notes: Key[] = [look.company ? 'offlineRegistered' : 'offlineUnknown', 'offlineNoChecks'];
  if (!look.company && !look.alreadyInside) notes.push('offlineUnknownEntry');
  notes.push('offlineMustLog');
  return notes;
}

/**
 * A time on the guard screen, in the building's time zone rather than the phone's (AC-ALL-8). A zone the browser
 * does not know falls back to India, as the console does.
 */
export function clock(iso: string, lang: Lang, timeZone: string): string {
  const locale = lang === 'en' ? 'en-IN' : `${lang}-IN`;
  const format = (zone: string) =>
    new Date(iso).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: zone,
    });
  try {
    return format(timeZone);
  } catch {
    return format('Asia/Kolkata');
  }
}
