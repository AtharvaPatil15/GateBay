import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { rangeText, zonedInstant } from '../src/lib/time';
import { CATALOGS, LANGS } from '../src/app/gate/i18n';
import { dayClock, passNote, type Lookup } from '../src/app/gate/view';
import { BuildingService } from '../src/server/building';
import { GateService } from '../src/server/gate';
import { errorText, problemCode } from '../src/server/messages';
import { PassService, passWindow } from '../src/server/passes';
import type { AuthContext } from '../src/server/auth/types';
import { ID, setup, signIn, type Fixture } from './helpers';

/** AC-PASS-2: a pass can start later and span several days, in the building's own time zone. */
const iso = (local: string, zone: string, pick: 'first' | 'last' = 'first') =>
  zonedInstant(local, zone, pick)?.toISOString() ?? null;
const NOW = new Date('2027-01-05T06:00:00Z');
const code = (fn: () => unknown): string => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return problemCode(e as AppError);
  }
};

describe('a date and time typed in a building’s time zone', () => {
  it('becomes the right instant, in winter and in summer', () => {
    expect(iso('2027-01-10T09:00', 'Asia/Kolkata')).toBe('2027-01-10T03:30:00.000Z');
    expect(iso('2027-01-10T09:00', 'Europe/London')).toBe('2027-01-10T09:00:00.000Z');
    expect(iso('2027-07-10T09:00', 'Europe/London')).toBe('2027-07-10T08:00:00.000Z');
    expect(iso('2027-01-10T09:00', 'Not/AZone')).toBe('2027-01-10T03:30:00.000Z');
  });

  it('is right in the hours next to a clock change', () => {
    // London: 01:00 jumps to 02:00 on 28 March 2027; 02:00 falls back to 01:00 on 31 October 2027
    expect(iso('2027-03-28T00:59', 'Europe/London')).toBe('2027-03-28T00:59:00.000Z');
    expect(iso('2027-03-28T02:00', 'Europe/London')).toBe('2027-03-28T01:00:00.000Z');
    expect(iso('2027-10-31T00:59', 'Europe/London')).toBe('2027-10-30T23:59:00.000Z');
    expect(iso('2027-10-31T02:00', 'Europe/London')).toBe('2027-10-31T02:00:00.000Z');
  });

  it('a time that is skipped moves on by the hour, and one that happens twice can be either', () => {
    expect(iso('2027-03-28T01:30', 'Europe/London')).toBe('2027-03-28T01:30:00.000Z'); // 02:30 there
    expect(iso('2027-03-14T02:30', 'America/New_York')).toBe('2027-03-14T07:30:00.000Z'); // 03:30 there
    expect(iso('2027-10-31T01:30', 'Europe/London', 'first')).toBe('2027-10-31T00:30:00.000Z');
    expect(iso('2027-10-31T01:30', 'Europe/London', 'last')).toBe('2027-10-31T01:30:00.000Z');
  });

  it('is refused when it is not a real date and time', () => {
    for (const bad of ['', 'tomorrow', '2027-02-30T10:00', '2027-01-10', '2027-01-10T24:30'])
      expect(iso(bad, 'Asia/Kolkata')).toBeNull();
  });
});

describe('the window a form asks for', () => {
  const w = (starts: string, hours: string, ends: string, zone = 'Asia/Kolkata') =>
    passWindow({ starts, hours, ends }, zone, NOW);

  it('is from now for some hours, or from a start to an end days later', () => {
    expect(w('', '4', '')).toEqual({ validFrom: NOW, validTo: new Date('2027-01-05T10:00:00Z') });
    expect(w('2027-01-10T09:00', '4', '')).toEqual({
      validFrom: new Date('2027-01-10T03:30:00Z'),
      validTo: new Date('2027-01-10T07:30:00Z'),
    });
    // an end replaces the hours, which the form always sends
    expect(w('2027-01-10T09:00', '4', '2027-01-14T18:00')).toEqual({
      validFrom: new Date('2027-01-10T03:30:00Z'),
      validTo: new Date('2027-01-14T12:30:00Z'),
    });
  });

  it('keeps the same time of day across a clock change', () => {
    const r = w('2027-03-27T09:00', '1', '2027-03-29T09:00', 'Europe/London');
    expect(r.validTo.getTime() - r.validFrom.getTime()).toBe(47 * 3600_000);
    expect(rangeText(r.validFrom, r.validTo, 'Europe/London')).toBe(
      '2027-03-27 09:00 to 2027-03-29 09:00',
    );
  });

  it('names what was typed wrong', () => {
    expect(code(() => w('nope', '4', ''))).toBe('pass_bad_start');
    expect(code(() => w('', '4', '2027-02-30T10:00'))).toBe('pass_bad_end');
    for (const h of ['', '0', '-2', '1.5', '745', 'x'])
      expect(code(() => w('', h, ''))).toBe('pass_bad_hours');
  });
});

describe('how a window reads', () => {
  it('names the second day only when there is one', () => {
    const from = new Date('2027-01-10T03:30:00Z');
    expect(rangeText(from, new Date('2027-01-10T12:30:00Z'), 'Asia/Kolkata')).toBe(
      '2027-01-10 09:00 to 18:00',
    );
    expect(rangeText(from, new Date('2027-01-10T18:30:00Z'), 'Asia/Kolkata')).toBe(
      '2027-01-10 09:00 to 2027-01-11 00:00',
    );
  });

  it('the guard is told why a pass does not work yet, in every language', () => {
    const look = (when: 'before' | 'during' | 'after') =>
      ({ pass: { validFrom: '', validTo: '', when } }) as Lookup;
    expect(passNote({} as Lookup)).toBeNull();
    expect(passNote(look('during'))).toBe('passWindow');
    expect(passNote(look('before'))).toBe('passStarts');
    expect(passNote(look('after'))).toBe('passEnded');
    for (const lang of LANGS) {
      expect(CATALOGS[lang].passStarts).toContain('{from}');
      expect(CATALOGS[lang].passStarts).toContain('{to}');
      expect(CATALOGS[lang].passEnded).toContain('{to}');
    }
    expect(dayClock('2027-01-10T20:00:00Z', 'en', 'Asia/Kolkata')).toContain('11 Jan 2027');
    expect(dayClock('2027-01-10T20:00:00Z', 'en', 'Europe/London')).toContain('10 Jan 2027');
  });
});

describe('passes with a later start', () => {
  let f: Fixture;
  let passes: PassService;
  let gate: GateService;
  let mgr: AuthContext;
  let ca1: AuthContext;
  let guard: AuthContext;
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const at = (ms: number) => new Date(Date.now() + ms);
  const problem = async (from: number, to: number) => {
    const e = await passes
      .create(ca1, { visitorName: 'Limit Test', validFrom: at(from), validTo: at(to) })
      .then(
        () => null,
        (x: unknown) => x,
      );
    expect(e).toBeInstanceOf(AppError);
    return problemCode(e as AppError);
  };

  beforeAll(async () => {
    f = await setup();
    passes = new PassService(f.db, f.config.APP_SECRET, 'http://localhost:3000');
    gate = new GateService(f.db);
    mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
    ca1 = (await signIn(f, 'admin.a1@example.com')).ctx;
    const dev = await f.auth.registerDevice(mgr, 'Pass test phone');
    guard = (await signIn(f, 'guard.a@example.com', dev.key)).ctx;
  });
  afterAll(async () => {
    await f.close();
  });

  it('the server refuses each limit with its own words', async () => {
    expect(await problem(-10 * 60_000, HOUR)).toBe('pass_start_past');
    expect(await problem(91 * DAY, 92 * DAY)).toBe('pass_start_far');
    expect(await problem(2 * DAY, DAY)).toBe('pass_end_order');
    expect(await problem(DAY, 33 * DAY)).toBe('pass_too_long');
    for (const c of ['pass_start_past', 'pass_start_far', 'pass_end_order', 'pass_too_long'])
      expect(errorText(c)).not.toBe(errorText('something_unknown'));
  });

  it('list, visitor page, message and guard check show the window in the building’s zone', async () => {
    await f.admin.query(`UPDATE building SET timezone = 'Europe/London' WHERE id = $1`, [
      ID.buildingA,
    ]);
    try {
      const { timeZone } = await passes.formDefaults(ca1);
      expect(timeZone).toBe('Europe/London');
      const day = (n: number) =>
        at(n * DAY)
          .toISOString()
          .slice(0, 10);
      const window = passWindow(
        { starts: `${day(5)}T09:00`, hours: '4', ends: `${day(8)}T18:00` },
        timeZone,
        new Date(),
      );
      const r = await passes.create(ca1, {
        visitorName: 'Later Visitor',
        email: 'later@example.com',
        phone: '+910000000008',
        maxEntries: 3,
        ...window,
      });
      if (r.existing) throw new Error('unexpected');

      const listed = (await passes.list(ca1)).rows.find((p) => p.id === r.id)!;
      expect(listed).toMatchObject({ status: 'ACTIVE', upcoming: true });
      const words = `${day(5)} 09:00 to ${day(8)} 18:00`;
      expect(rangeText(listed.validFrom, listed.validTo, timeZone)).toBe(words);

      const page = await passes.page(r.link.split('/p/')[1]!);
      expect(page).toMatchObject({ timeZone: 'Europe/London', validFrom: window.validFrom });

      const { rows } = await f.admin.query(
        `SELECT channel::text, body_rendered FROM notification WHERE visitor_pass_id = $1 ORDER BY 1`,
        [r.id],
      );
      expect(rows.map((x) => x.channel)).toEqual(['EMAIL', 'SMS']);
      expect(rows[0].body_rendered).toContain(`${day(5)} 09:00 (Europe/London)`);
      expect(rows[0].body_rendered).toContain(`${day(8)} 18:00 (Europe/London)`);
      expect(rows[1].body_rendered).toContain(words);

      // Too early: the guard is not told to let the car in, and is told when the pass starts.
      const passId = (await passes.resolve(guard, { code: r.code }))!;
      const look = await gate.lookup(guard, { plate: 'MH12LT0001', gateId: ID.gateA, passId });
      expect(look.outcome).toBe('ASK');
      expect(look.pass).toEqual({ ...window, when: 'before' });
      // A pass for later does not stand in the way of one for today.
      const today = await passes.create(ca1, {
        visitorName: 'Later Visitor',
        validTo: at(4 * HOUR),
      });
      expect(today.existing).toBe(false);
    } finally {
      await f.admin.query(`UPDATE building SET timezone = 'Asia/Kolkata' WHERE id = $1`, [
        ID.buildingA,
      ]);
    }
  });

  it('a pass of several days works on a later day, and ends', async () => {
    const r = await passes.create(ca1, {
      visitorName: 'Week Visitor',
      maxEntries: 5,
      validTo: at(5 * DAY),
    });
    if (r.existing) throw new Error('unexpected');
    const passId = (await passes.resolve(guard, { code: r.code }))!;
    const shift = (days: number) =>
      f.admin.query(
        `UPDATE visitor_pass SET valid_from = valid_from - make_interval(days => $2),
                                 valid_to = valid_to - make_interval(days => $2) WHERE id = $1`,
        [r.id, days],
      );
    const look = () => gate.lookup(guard, { plate: 'MH12LT0002', gateId: ID.gateA, passId });
    await shift(3);
    expect(await look()).toMatchObject({ reason: 'PASS_VALID', pass: { when: 'during' } });
    await shift(3);
    expect(await look()).toMatchObject({ outcome: 'ASK', pass: { when: 'after' } });
  });

  it('the pass form starts with what the building set (AC-SET-4)', async () => {
    const building = new BuildingService(f.db);
    const before = await building.getSettings(mgr);
    expect(before).toMatchObject({ passDefaultHours: 4, passDefaultEntries: 1 });
    await building.updateSettings(mgr, { ...before, passDefaultHours: 9, passDefaultEntries: 2 });
    expect(await passes.formDefaults(ca1)).toMatchObject({ hours: 9, entries: 2 });
  });
});
