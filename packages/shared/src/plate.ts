/**
 * Plate normalisation (PRD: uppercase, keep only A to Z and 0 to 9).
 * Near matches are suggestions elsewhere and never let a vehicle in on their own.
 */
const PLATE = /^[A-Z0-9]{6,12}$/;

export type PlateResult =
  | { ok: true; plate: string }
  | { ok: false; reason: 'empty' | 'too_short' | 'too_long' | 'invalid_characters' };

export function normalisePlate(input: string): PlateResult {
  // NFKC folds full-width letters and digits to plain ones. Anything else that is not a Latin letter, a digit
  // or a common separator (for example a Cyrillic look-alike) is refused, never dropped or mapped, because
  // dropping it would silently turn the input into a different plate.
  // The check comes before upper-casing, because upper-casing itself maps some look-alikes (dotless i, sharp s).
  const folded = input.normalize('NFKC');
  if (/[^A-Za-z0-9\s\-.\u00B7_/]/.test(folded)) return { ok: false, reason: 'invalid_characters' };
  const plate = folded.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (plate.length === 0) return { ok: false, reason: 'empty' };
  if (plate.length < 6) return { ok: false, reason: 'too_short' };
  if (plate.length > 12) return { ok: false, reason: 'too_long' };
  return PLATE.test(plate) ? { ok: true, plate } : { ok: false, reason: 'empty' };
}

/** Standard Indian format (two letters, 1 to 2 digits, 0 to 3 letters, four digits) or the BH series. */
const INDIAN = /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/;
/** A hint for the interface only: plates that do not match are still accepted. */
export const looksLikeIndianPlate = (plate: string): boolean => INDIAN.test(plate);
