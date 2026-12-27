import { describe, expect, it } from 'vitest';
import {
  burnPasswordCheck,
  checkPassword,
  hashPassword,
  hashToken,
  hmac,
  looksLikeIndianPlate,
  newOtpCode,
  newToken,
  normalisePlate,
  csvCell,
  csvRow,
  parseCsv,
  safeEqual,
  verifyPassword,
} from '../src/index';

describe('normalisePlate', () => {
  const ok = (s: string) => {
    const r = normalisePlate(s);
    return r.ok ? r.plate : r.reason;
  };
  it('uppercases and strips spaces, hyphens, dots and edge whitespace', () => {
    expect(ok('  mh 12-ab.1234 ')).toBe('MH12AB1234');
    expect(ok('mh12ab1234')).toBe('MH12AB1234');
  });
  it('folds full-width characters but refuses look-alike letters from other alphabets', () => {
    expect(ok('ＭＨ１２ＡＢ１２３４')).toBe('MH12AB1234');
    expect(ok('MH12ıB1234')).toBe('invalid_characters'); // dotless i would upper-case to I
    expect(ok('MH12ßB1234')).toBe('invalid_characters'); // sharp s would upper-case to SS
    expect(ok('МН12АВ1234')).toBe('invalid_characters'); // Cyrillic М Н А В are refused, never dropped or mapped
  });
  it('rejects empty, too short and too long', () => {
    expect(ok('')).toBe('empty');
    expect(ok('---')).toBe('empty');
    expect(ok('MH12A')).toBe('too_short');
    expect(ok('MH12AB1234567')).toBe('too_long');
  });
  it('accepts the BH series and two-wheeler plates', () => {
    expect(ok('22 BH 1234 AA')).toBe('22BH1234AA');
    expect(ok('KA01HG0007')).toBe('KA01HG0007');
  });
  it('is only a hint whether a plate looks Indian', () => {
    expect(looksLikeIndianPlate('MH12AB1234')).toBe(true);
    expect(looksLikeIndianPlate('22BH1234AA')).toBe(true);
    expect(looksLikeIndianPlate('ZZZZZZZZ')).toBe(false);
  });
});

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
    expect(await verifyPassword('not a hash', 'x')).toBe(false);
  });
  it('salts every hash differently', async () => {
    expect(await hashPassword('same password here')).not.toBe(
      await hashPassword('same password here'),
    );
  });
  it('enforces length and a small deny list', () => {
    expect(checkPassword('short', 'a@example.com')).toEqual({ ok: false, reason: 'too_short' });
    expect(checkPassword('x'.repeat(129), 'a@example.com')).toEqual({
      ok: false,
      reason: 'too_long',
    });
    expect(checkPassword('Person@Example.com', 'person@example.com')).toEqual({
      ok: false,
      reason: 'same_as_email',
    });
    expect(checkPassword('password1234', 'a@example.com')).toEqual({
      ok: false,
      reason: 'too_common',
    });
    expect(checkPassword('a perfectly fine passphrase', 'a@example.com')).toEqual({ ok: true });
  });
  it('burns comparable time for an unknown account', async () => {
    await expect(burnPasswordCheck('anything')).resolves.toBeUndefined();
  });
});

describe('tokens', () => {
  it('makes unique 256-bit tokens and stable hashes', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('makes six-digit codes, keeping leading zeros', () => {
    for (let i = 0; i < 200; i++) expect(newOtpCode()).toMatch(/^\d{6}$/);
  });
  it('compares in constant time and keys hmacs by secret', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(hmac('k1', 'data')).not.toBe(hmac('k2', 'data'));
  });
});

describe('parseCsv', () => {
  const cells = (text: string) => parseCsv(text).map((r) => r.cells);
  it('gives the line each row starts on', () => {
    expect(parseCsv('a\r\n\r\n"x\r\ny",1\nb').map((r) => r.line)).toEqual([1, 3, 5]);
  });
  it('reads plain rows, CRLF, a BOM and blank lines', () => {
    expect(cells('\uFEFFa,b\r\n1,2\n\n3,4\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });
  it('reads quoted fields with commas, quotes and newlines', () => {
    expect(cells('a,"b,c","say ""hi""","x\ny"\n')).toEqual([['a', 'b,c', 'say "hi"', 'x\ny']]);
  });
  it('keeps empty fields and a final row without a newline', () => {
    expect(cells('a,,c\n,,')).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
    ]);
  });
  it('rejects an unterminated quote and too many rows', () => {
    expect(() => parseCsv('a,"b')).toThrow('unterminated_quote');
    expect(() => parseCsv('1\n2\n3\n', { maxRows: 2 })).toThrow('too_many_rows');
  });
});

describe('csvCell and csvRow', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+cmd', "'+cmd"],
    ['-2', "'-2"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tTAB', "'\tTAB"],
    ['plain', 'plain'],
    ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ['two\nlines', '"two\nlines"'],
    ['=x,y', `"'=x,y"`],
  ])('%j becomes %j', (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it('formats numbers, booleans, dates, null and undefined', () => {
    expect(csvCell(7)).toBe('7');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(new Date('2026-12-22T10:00:00Z'))).toBe('2026-12-22T10:00:00.000Z');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('joins a row', () => {
    expect(csvRow(['MH12AB1234', 'Acme, Ltd', '=bad'])).toBe(`MH12AB1234,"Acme, Ltd",'=bad`);
  });
});
