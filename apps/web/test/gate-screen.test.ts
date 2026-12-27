import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@gatebay/db';
import { normalisePlate } from '@gatebay/shared/plate';
import { POST as lookupRoute } from '../src/app/api/gate/lookup/route';
import { POST as passRoute } from '../src/app/api/gate/pass-check/route';
import { POST as refusalRoute } from '../src/app/api/gate/refusals/route';
import { CATALOGS, LANGS, type Key } from '../src/app/gate/i18n';
import { clock, offlineLook, offlineNotes, resultHeadline, resultTone } from '../src/app/gate/view';
import { buildingDay } from '../src/server/gate';

/** No database here: an invalid plate must be refused before anything is read. */
vi.mock('server-only', () => ({}));
vi.mock('../src/server/session', () => ({
  currentAuth: async () => ({ userId: 'u', buildingId: 'b', deviceId: null, role: 'guard' }),
}));
vi.mock('../src/server/container', async () => {
  const { GateService: Service } = await import('../src/server/gate');
  const gate = new Service({
    withContext: () => {
      throw new Error('the database was reached');
    },
  } as unknown as Db);
  return {
    services: () => ({
      gate,
      auth: { checkCsrf: () => undefined },
      passes: { resolve: async () => 'a-pass' },
    }),
  };
});

const usage = { buildingInside: 3, totalBays: 100 };
const unknown = offlineLook('MH12AB1234', null, false, usage);
const registered = offlineLook('MH12AB1234', 'Acme', false, usage);
const insideNow = offlineLook('MH12AB1234', null, true, usage);

describe('the offline result (AC-OFF-6, AC-OFF-7, AC-OFF-8)', () => {
  it('never reads as allowed and is never green', () => {
    for (const look of [unknown, registered, insideNow]) {
      expect(look.outcome).not.toBe('ALLOW');
      expect(resultTone(look, true)).not.toBe('ok');
      for (const lang of LANGS) {
        const headline = CATALOGS[lang][resultHeadline(look, true)];
        expect(headline).not.toContain(CATALOGS[lang].allowed);
        expect(headline).not.toContain(CATALOGS[lang].allowedFlagged);
      }
    }
  });

  it('says the guard decides and must log it', () => {
    expect(resultHeadline(unknown, true)).toBe('offlineDecide');
    expect(resultHeadline(registered, true)).toBe('offlineSavedAs');
    expect(resultHeadline(insideNow, true)).toBe('offlineInside');
    expect(CATALOGS.en.offlineDecide).toContain('you decide');
    for (const look of [unknown, registered, insideNow])
      expect(offlineNotes(look)).toContain('offlineMustLog');
  });

  it('says the blocklist and approvals cannot be checked, registered or not', () => {
    for (const look of [unknown, registered, insideNow])
      expect(offlineNotes(look)).toContain('offlineNoChecks');
    expect(CATALOGS.en.offlineNoChecks).toMatch(/blocklist.*approvals cannot be checked/);
    expect(CATALOGS.en.offlineBanner).toMatch(/blocklist and approvals cannot be checked/);
    expect(offlineNotes(registered)[0]).toBe('offlineRegistered');
    expect(offlineNotes(unknown)).toContain('offlineUnknownEntry');
    expect(offlineNotes(registered)).not.toContain('offlineUnknownEntry');
  });

  it('leaves the online answers as they were', () => {
    const allow = { ...registered, outcome: 'ALLOW' as const };
    expect(resultHeadline(allow, false)).toBe('allowed');
    expect(resultTone(allow, false)).toBe('ok');
    expect(resultHeadline({ ...allow, flagged: true }, false)).toBe('allowedFlagged');
    expect(resultHeadline({ ...unknown, outcome: 'DENY' }, false)).toBe('refused');
    expect(resultHeadline(unknown, false)).toBe('notYet');
    expect(resultHeadline(insideNow, false)).toBe('alreadyInside');
  });

  it('is never green for a car already inside, and stays red for a refused one', () => {
    const allow = { ...insideNow, outcome: 'ALLOW' as const };
    expect(resultTone(allow, false)).toBe('flag');
    expect(resultTone(insideNow, true)).toBe('flag');
    expect(resultTone({ ...insideNow, outcome: 'DENY' }, false)).toBe('deny');
  });

  it('has its own text in all three languages', () => {
    const keys: Key[] = [
      'offlineBanner',
      'offlineRegistered',
      'offlineUnknown',
      'offlineSavedAs',
      'offlineDecide',
      'offlineInside',
      'offlineNoChecks',
      'offlineUnknownEntry',
      'offlineMustLog',
      'offlinePass',
    ];
    for (const k of keys) {
      expect(CATALOGS.hi[k]).toMatch(/[\u0900-\u097F]/);
      expect(CATALOGS.mr[k]).toMatch(/[\u0900-\u097F]/);
    }
  });
});

describe('times in the building time zone (AC-ALL-8)', () => {
  const at = '2026-01-15T20:00:00Z';

  it('shows the building clock, whatever the zone of the phone', () => {
    expect(clock(at, 'en', 'Asia/Kolkata')).toMatch(/^0?1:30/);
    expect(clock(at, 'en', 'Asia/Dubai')).toMatch(/^12:00/);
    expect(clock(at, 'en', 'America/New_York')).toMatch(/^0?3:00/);
  });

  it('writes the time with Latin digits in every language', () => {
    for (const lang of LANGS) expect(clock(at, lang, 'Asia/Kolkata')).toMatch(/0?1:30/);
  });

  it('falls back to India for a zone it does not know', () => {
    expect(clock(at, 'en', 'Not/AZone')).toBe(clock(at, 'en', 'Asia/Kolkata'));
  });

  it('takes the building day for the saved plate list', () => {
    const now = new Date(at);
    expect(buildingDay(now, 'Asia/Kolkata').toISOString()).toBe('2026-01-16T00:00:00.000Z');
    expect(buildingDay(now, 'America/New_York').toISOString()).toBe('2026-01-15T00:00:00.000Z');
    expect(buildingDay(now, 'Not/AZone').toISOString()).toBe('2026-01-16T00:00:00.000Z');
  });
});

describe('invalid plates at the gate (exploratory finding 4, GATE-005)', () => {
  const cases = [
    ['AB1', 'too_short'],
    ['AB#12345', 'invalid_characters'],
    ['MH12AB1234567', 'too_long'],
    // Cyrillic capital Em and En, which look like M and H.
    ['\u041C\u041D12AB1234', 'invalid_characters'],
  ] as const;
  const routes = [
    ['lookup', lookupRoute],
    ['refusals', refusalRoute],
    ['pass-check', passRoute],
  ] as const;

  const post = (plate: string) =>
    new Request('http://gate.test/api/gate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://gate.test',
        host: 'gate.test',
      },
      body: JSON.stringify({
        plate,
        gateId: randomUUID(),
        clientEventId: randomUUID(),
        code: '123456',
      }),
    });

  for (const [plate, reason] of cases)
    it(`answers 400 with a plain message for ${JSON.stringify(plate)}`, async () => {
      expect(normalisePlate(plate)).toEqual({ ok: false, reason });
      for (const [name, route] of routes) {
        const res = await route(post(plate));
        expect([name, res.status]).toEqual([name, 400]);
        expect(await res.json()).toEqual({ error: { code: `plate_${reason}` } });
      }
      // The screen turns the code into a sentence in the guard's language.
      for (const lang of LANGS) expect(CATALOGS[lang][`err_plate_${reason}`]).toBeTruthy();
    });
});
