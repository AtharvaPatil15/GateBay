import type { Rng } from './prng';

/**
 * Generated plates follow the real shape (state code, district number, series letters, four digits) but are random.
 * Special series are never produced: no diplomatic or UN style letters, no armed forces arrow format, no
 * single-digit or round-number serials that could be a famous plate. Series letters skip I and O so they cannot be
 * mistaken for 1 and 0 by accident; deliberate look-alike pairs are made separately.
 */
const STATES = [
  'MH',
  'KA',
  'DL',
  'TN',
  'GJ',
  'UP',
  'RJ',
  'WB',
  'KL',
  'TS',
  'AP',
  'HR',
  'PB',
  'MP',
] as const;
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const BANNED_SERIES = new Set(['CD', 'CC', 'UN', 'AA', 'ZZ', 'XX']);

const letters = (rng: Rng, n: number): string =>
  Array.from({ length: n }, () => LETTERS[rng.int(0, LETTERS.length - 1)]).join('');

export function generatePlate(rng: Rng): string {
  for (;;) {
    const state = rng.pick(STATES);
    const district = String(rng.int(1, 60)).padStart(2, '0');
    const series = letters(rng, rng.chance(0.85) ? 2 : 1);
    const serial = String(rng.int(1001, 9998));
    if (BANNED_SERIES.has(series)) continue;
    if (/^(\d)\1{3}$/.test(serial) || serial.endsWith('000') || serial === '1234') continue;
    return `${state}${district}${series}${serial}`;
  }
}

/** Bharat series: two digit year, BH, four digits, one or two letters. */
export function generateBhPlate(rng: Rng): string {
  return `${rng.int(21, 27)}BH${rng.int(1001, 9998)}${letters(rng, 2)}`;
}

/** A second plate that differs only by a look-alike swap (0/O, 1/I, 8/B), used to exercise near-match checks. */
export function lookAlikeOf(plate: string): string | null {
  const swaps: Record<string, string> = { '0': 'O', '1': 'I', '8': 'B', O: '0', I: '1', B: '8' };
  for (let i = plate.length - 1; i >= 0; i--) {
    const s = swaps[plate[i]!];
    if (s) return plate.slice(0, i) + s + plate.slice(i + 1);
  }
  return null;
}
