import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dateText, dateTimeText, timeText } from '../src/app/_ui/format';
import { isoLocal } from '../src/lib/time';
import { BuildingService } from '../src/server/building';
import { FleetService, checkCsv } from '../src/server/fleet';
import {
  encodeNotice,
  errorText,
  matchNotice,
  problemCode,
  recordedAnswer,
} from '../src/server/messages';
import type { AuthContext } from '../src/server/auth/types';
import { ID, setup, signIn, type Fixture } from './helpers';

describe('messages come only from the person’s own action', () => {
  const cookie = encodeNotice({ nonce: 'n1', ok: 'added' });

  it('shows nothing for an address without the matching cookie', () => {
    expect(matchNotice(undefined, 'n1')).toBeNull();
    expect(matchNotice(cookie, undefined)).toBeNull();
    expect(matchNotice(cookie, 'n2')).toBeNull();
    expect(matchNotice('not json', 'n1')).toBeNull();
    expect(matchNotice(cookie, 'n1')?.ok).toBe('added');
  });

  it('drops the typed values, not the message, when the cookie would be too large', () => {
    const big = encodeNotice({
      nonce: 'n',
      e: 'invalid_invite',
      values: { name: 'अ'.repeat(600) },
    });
    expect(JSON.parse(big)).toEqual({ nonce: 'n', e: 'invalid_invite' });
  });

  it('an approval link reports success only for the answer that was recorded', () => {
    expect(recordedAnswer({ status: 'PENDING', tokenUsed: false }, 'approved')).toBeNull();
    expect(recordedAnswer({ status: 'APPROVED', tokenUsed: false }, 'approved')).toBeNull();
    expect(recordedAnswer({ status: 'DECLINED', tokenUsed: true }, 'approved')).toBeNull();
    expect(recordedAnswer(null, 'approved')).toBeNull();
    expect(recordedAnswer({ status: 'APPROVED', tokenUsed: true }, 'approved')).toBe('approved');
    expect(recordedAnswer({ status: 'DECLINED', tokenUsed: true }, 'declined')).toBe('declined');
  });

  it('names the field that was refused', () => {
    expect(problemCode({ code: 'invalid_pass', details: ['email'] })).toBe('invalid_pass_email');
    expect(problemCode({ code: 'plate_too_short' })).toBe('plate_too_short');
    for (const c of ['email_unavailable', 'csv_missing_plate_column', 'csv_unreadable'])
      expect(errorText(c)).not.toBe(errorText('something_unknown'));
  });
});

describe('times are shown in the building’s zone', () => {
  const at = new Date('2026-12-31T20:00:05Z');
  it('converts, and falls back to India for an unknown zone', () => {
    expect(dateTimeText(at, 'Asia/Kolkata')).toBe('2027-01-01 01:30');
    expect(timeText(at, 'UTC')).toBe('20:00:05');
    expect(dateText(at, 'Not/AZone')).toBe('2027-01-01');
    expect(dateText('2026-05-01', 'Asia/Kolkata')).toBe('2026-05-01');
  });

  it('writes a moment for a file with the offset that held then', () => {
    expect(isoLocal(at, 'Asia/Kolkata')).toBe('2027-01-01T01:30:05+05:30');
    expect(isoLocal(at, 'Not/AZone')).toBe('2027-01-01T01:30:05+05:30');
    expect(isoLocal(at, 'UTC')).toBe('2026-12-31T20:00:05+00:00');
    expect(isoLocal(at, 'America/New_York')).toBe('2026-12-31T15:00:05-05:00');
    // 01:30 happens twice in London on 31 October 2027; the offset says which one
    const first = new Date('2027-10-31T00:30:00Z');
    expect(isoLocal(first, 'Europe/London')).toBe('2027-10-31T01:30:00+01:00');
    expect(isoLocal(new Date('2027-10-31T01:30:00Z'), 'Europe/London')).toBe(
      '2027-10-31T01:30:00+00:00',
    );
  });
});

describe('CSV column names', () => {
  it('reads the names shown on screen and the longer ones', () => {
    for (const header of [
      'plate,owner,type,valid_until',
      'plate,owner_name,vehicle_type,valid_until',
    ])
      expect(checkCsv(`${header}\nMH12AB1234,Asha,two wheeler,`).accepted[0]).toMatchObject({
        ownerName: 'Asha',
        vehicleType: 'TWO_WHEELER',
      });
  });

  it('calls a file with a NUL character unreadable', () => {
    expect(() => checkCsv('plate\nMH12\u0000')).toThrow('csv_unreadable');
  });
});

describe('console services', () => {
  let f: Fixture;
  let fleet: FleetService;
  let mgr: AuthContext;
  let admin2: AuthContext;

  beforeAll(async () => {
    f = await setup();
    fleet = new FleetService(f.db);
    mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
    admin2 = (await signIn(f, 'admin.a2@example.com')).ctx;
  });
  afterAll(async () => {
    await f.close();
  });

  it('a search with a NUL character finds nothing instead of failing', async () => {
    expect((await fleet.listVehicles(mgr, { search: '\u0000' })).rows).toEqual([]);
  });

  it('a company is renamed, and a name already taken is refused by name', async () => {
    const id = await fleet.createCompany(mgr, { name: 'Console Test Co', bayLimit: 1 });
    await fleet.createCompany(mgr, { name: 'Console Other Co', bayLimit: 1 });
    await fleet.updateCompany(mgr, id, { name: 'Console Renamed Co' });
    await expect(fleet.updateCompany(mgr, id, { name: 'Console Other Co' })).rejects.toMatchObject({
      code: 'company_name_in_use',
    });
  });

  it('a vehicle is read for editing only within the caller’s scope', async () => {
    const id = await fleet.addVehicle(mgr, { plate: 'MH14ZX9001', companyId: ID.companyA1 });
    await fleet.updateVehicle(mgr, id, { ownerName: 'Ravi', validUntil: '2030-01-31' });
    expect(await fleet.getVehicle(mgr, id)).toMatchObject({
      ownerName: 'Ravi',
      validUntil: '2030-01-31',
    });
    expect(await fleet.getVehicle(admin2, id)).toBeNull();
    expect(await fleet.getVehicle(mgr, 'not-an-id')).toBeNull();
  });

  it('the overview lists the waiting requests it counts', async () => {
    const o = await new BuildingService(f.db).overview(mgr);
    expect(o.waiting.length).toBe(Math.min(o.requestsWaiting, 20));
  });
});
