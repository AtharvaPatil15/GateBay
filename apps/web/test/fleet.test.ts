import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@gatebay/shared';
import { CSV_MAX_ROWS, FleetService, checkCsv } from '../src/server/fleet';
import { ID, setup, signIn, type Fixture } from './helpers';

let f: Fixture;
let fleet: FleetService;
beforeAll(async () => {
  f = await setup();
  fleet = new FleetService(f.db);
});
afterAll(async () => {
  await f.close();
});
const rejects = async (p: Promise<unknown>, expected: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(expected);
};

describe('companies', () => {
  it('a manager creates and edits companies; occupancy appears; nobody else can write', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const id = await fleet.createCompany(mgr.ctx, { name: 'Synthetic Tenant', bayLimit: 7 });
    const list = await fleet.listCompanies(mgr.ctx);
    expect(list.find((c) => c.id === id)).toMatchObject({
      name: 'Synthetic Tenant',
      bayLimit: 7,
      vehicles: 0,
      inside: 0,
    });
    await fleet.updateCompany(mgr.ctx, id, { bayLimit: 9, status: 'SUSPENDED' });
    expect((await fleet.listCompanies(mgr.ctx)).find((c) => c.id === id)).toMatchObject({
      bayLimit: 9,
      status: 'SUSPENDED',
    });
    await rejects(fleet.createCompany(mgr.ctx, { name: '', bayLimit: 1 }), 'invalid_company');
    await rejects(fleet.createCompany(mgr.ctx, { name: 'x', bayLimit: -1 }), 'invalid_company');

    const admin = await signIn(f, 'admin.a2@example.com');
    await rejects(fleet.createCompany(admin.ctx, { name: 'Nope', bayLimit: 1 }), 'forbidden');
    await rejects(fleet.updateCompany(admin.ctx, id, { bayLimit: 99 }), 'forbidden');
    // A company admin sees only their own company in the list.
    expect((await fleet.listCompanies(admin.ctx)).map((c) => c.id)).toEqual([ID.companyA2]);
  });

  it('a suspended company cannot add vehicles through its admin, but the manager can', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    const admin = await signIn(f, 'admin.a2@example.com');
    await fleet.updateCompany(mgr.ctx, ID.companyA2, { status: 'SUSPENDED' });
    try {
      await rejects(
        fleet.addVehicle(admin.ctx, { plate: 'MH12ZZ7001', vehicleType: 'CAR' }),
        'company_suspended',
      );
      await rejects(fleet.csvDryRun(admin.ctx, { text: 'plate\nMH12ZZ7002' }), 'company_suspended');
      const id = await fleet.addVehicle(mgr.ctx, {
        plate: 'MH12ZZ7003',
        vehicleType: 'CAR',
        companyId: ID.companyA2,
      });
      expect(id).toBeTruthy();
    } finally {
      await fleet.updateCompany(mgr.ctx, ID.companyA2, { status: 'ACTIVE' });
    }
    const ok = await fleet.addVehicle(admin.ctx, { plate: 'MH12ZZ7004', vehicleType: 'CAR' });
    expect(ok).toBeTruthy();
  });

  it('a manager of another building cannot edit it', async () => {
    const mgrB = await signIn(f, 'mgr.b@example.com');
    await rejects(fleet.updateCompany(mgrB.ctx, ID.companyA1, { bayLimit: 1 }), 'not_found');
  });
});

describe('vehicles', () => {
  it('adds a vehicle with a normalised plate and lists it for the right people only', async () => {
    const admin = await signIn(f, 'admin.a1@example.com');
    const id = await fleet.addVehicle(admin.ctx, {
      plate: 'mh 12 ef-3001',
      ownerName: 'Synthetic Owner',
      vehicleType: 'CAR',
    });
    const mine = await fleet.listVehicles(admin.ctx, { search: 'mh12ef' });
    expect(mine.rows).toEqual([
      expect.objectContaining({
        id,
        plate: 'MH12EF3001',
        ownerName: 'Synthetic Owner',
        company: expect.objectContaining({ id: ID.companyA1 }),
      }),
    ]);
    const other = await signIn(f, 'admin.a2@example.com');
    expect((await fleet.listVehicles(other.ctx, { search: 'MH12EF3001' })).rows).toHaveLength(0);
    const mgr = await signIn(f, 'mgr.a@example.com');
    expect((await fleet.listVehicles(mgr.ctx, { search: 'MH12EF3001' })).rows).toHaveLength(1);
    const mgrB = await signIn(f, 'mgr.b@example.com');
    expect((await fleet.listVehicles(mgrB.ctx, { search: 'MH12EF3001' })).rows).toHaveLength(0);
  });

  it('forces a company admin into their own company, whatever the request says', async () => {
    const admin = await signIn(f, 'admin.a1@example.com');
    const id = await fleet.addVehicle(admin.ctx, { plate: 'MH12EF3002', companyId: ID.companyA2 });
    const row = await f.admin.query(`SELECT company_id FROM vehicle WHERE id = $1`, [id]);
    expect(row.rows[0].company_id).toBe(ID.companyA1);
  });

  it('refuses a second active vehicle with the same plate without saying who has it; allows it after deactivation', async () => {
    const a1 = await signIn(f, 'admin.a1@example.com');
    const a2 = await signIn(f, 'admin.a2@example.com');
    const first = await fleet.addVehicle(a1.ctx, { plate: 'MH12AB1003' });
    const e = await fleet.addVehicle(a2.ctx, { plate: 'MH 12 AB 1003' }).then(
      () => null,
      (x: unknown) => x as AppError,
    );
    expect(e?.code).toBe('plate_in_use');
    expect(e?.message).not.toMatch(/Brightpath|company/i);
    await fleet.updateVehicle(a1.ctx, first, { active: false });
    await fleet.addVehicle(a2.ctx, { plate: 'MH12AB1003' });
    await rejects(fleet.updateVehicle(a1.ctx, first, { active: true }), 'plate_in_use');
  });

  it('validates input and enforces who may write', async () => {
    const mgr = await signIn(f, 'mgr.a@example.com');
    await rejects(fleet.addVehicle(mgr.ctx, { plate: 'MH12AB1004' }), 'company_required');
    await rejects(
      fleet.addVehicle(mgr.ctx, { plate: 'AB1', companyId: ID.companyA1 }),
      'plate_too_short',
    );
    await rejects(
      fleet.addVehicle(mgr.ctx, {
        plate: 'MH12AB1004',
        companyId: ID.companyA1,
        validUntil: '2026-02-31',
      }),
      'invalid_vehicle',
    );
    await rejects(
      fleet.addVehicle(mgr.ctx, { plate: 'MH12AB1004', companyId: ID.companyB1 }),
      'forbidden',
    );
    const guard = await signIn(
      f,
      'guard.a@example.com',
      (await f.auth.registerDevice(mgr.ctx, 'Gate phone')).key,
    );
    await rejects(fleet.addVehicle(guard.ctx, { plate: 'MH12AB1005' }), 'forbidden');
  });

  it('cannot edit or deactivate a vehicle of another company or building', async () => {
    const a1 = await signIn(f, 'admin.a1@example.com');
    const id = await fleet.addVehicle(a1.ctx, { plate: 'MH12AB1006' });
    const a2 = await signIn(f, 'admin.a2@example.com');
    await rejects(fleet.updateVehicle(a2.ctx, id, { active: false }), 'not_found');
    const mgrB = await signIn(f, 'mgr.b@example.com');
    await rejects(fleet.updateVehicle(mgrB.ctx, id, { ownerName: 'x' }), 'not_found');
  });
});

describe('CSV import', () => {
  const csv = (rows: string[]) => ['plate,owner_name,vehicle_type,valid_until', ...rows].join('\n');

  it('checks rows without writing vehicles, then commits once', async () => {
    const admin = await signIn(f, 'admin.a1@example.com');
    const text = csv([
      'MH12CD2001,"Owner, One",car,2027-01-31',
      'MH12CD2002,,two-wheeler,',
      'bad,,,',
      'MH12CD2001,,,',
      'MH12CD2003,,bus,',
    ]);
    const r = await fleet.csvDryRun(admin.ctx, { text });
    expect(r.accepted).toBe(2);
    expect(r.rejected.map((x) => x.reason)).toEqual([
      'plate_too_short',
      'duplicate_in_file',
      'bad_vehicle_type',
    ]);
    expect((await fleet.listVehicles(admin.ctx, { search: 'MH12CD' })).total).toBe(0);
    expect(await fleet.csvCommit(admin.ctx, r.importId)).toEqual({ inserted: 2, skipped: 0 });
    expect((await fleet.listVehicles(admin.ctx, { search: 'MH12CD' })).total).toBe(2);
    await rejects(fleet.csvCommit(admin.ctx, r.importId), 'import_unavailable'); // replay inserts nothing
    expect((await fleet.listVehicles(admin.ctx, { search: 'MH12CD' })).total).toBe(2);
  });

  it('an expired check cannot be committed', async () => {
    const admin = await signIn(f, 'admin.a1@example.com');
    const r = await fleet.csvDryRun(admin.ctx, { text: csv(['MH12CD2010']) });
    await f.admin.query(
      `UPDATE csv_import SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [r.importId],
    );
    await rejects(fleet.csvCommit(admin.ctx, r.importId), 'import_unavailable');
  });

  it('plates another company holds are skipped at commit and never named', async () => {
    const a1 = await signIn(f, 'admin.a1@example.com');
    const a2 = await signIn(f, 'admin.a2@example.com');
    await fleet.addVehicle(a1.ctx, { plate: 'MH12CD2020' });
    const r = await fleet.csvDryRun(a2.ctx, { text: csv(['MH12CD2020', 'MH12CD2021']) });
    expect(r.accepted).toBe(2); // this admin cannot see the other company's vehicle
    expect(await fleet.csvCommit(a2.ctx, r.importId)).toEqual({ inserted: 1, skipped: 1 });
  });

  it('another person cannot commit somebody else’s check, and a company admin cannot target another company', async () => {
    const a1 = await signIn(f, 'admin.a1@example.com');
    const a2 = await signIn(f, 'admin.a2@example.com');
    const r = await fleet.csvDryRun(a1.ctx, { text: csv(['MH12CD2030']), companyId: ID.companyA2 });
    await rejects(fleet.csvCommit(a2.ctx, r.importId), 'import_unavailable');
    const row = await f.admin.query(`SELECT company_id FROM csv_import WHERE id = $1`, [
      r.importId,
    ]);
    expect(row.rows[0].company_id).toBe(ID.companyA1);
  });

  it('names the line a person sees in the file, past blank lines and line breaks inside quotes', () => {
    const text = [
      'plate,owner_name', // 1
      '', // 2
      'bad,', // 3
      'MH12CD2040,"Two', // 4
      'lines"', // 5
      'MH12CD2040,', // 6
      '', // 7
      'MH12CD2041,', // 8
    ];
    for (const end of ['\n', '\r\n', '\r']) {
      const r = checkCsv(text.join(end));
      expect(r.rejected.map((x) => [x.line, x.reason])).toEqual([
        [3, 'plate_too_short'],
        [6, 'duplicate_in_file'],
      ]);
      expect(r.accepted.map((x) => x.line)).toEqual([4, 8]);
    }
    // Blank lines above the header count too.
    expect(checkCsv('\n\nplate\nbad').rejected[0]!.line).toBe(4);
  });

  it('rejects oversized files, too many rows and a missing plate column', () => {
    expect(() => checkCsv('owner\nx')).toThrow(AppError);
    const many = csv(
      Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => `MH12ZZ${String(i).padStart(4, '0')}`),
    );
    expect(() => checkCsv(many)).toThrow(AppError);
    expect(() => checkCsv('plate\n' + 'x'.repeat(1_100_000))).toThrow(AppError);
    expect(
      checkCsv(
        csv(Array.from({ length: CSV_MAX_ROWS }, (_, i) => `MH12ZZ${String(i).padStart(4, '0')}`)),
      ).accepted,
    ).toHaveLength(CSV_MAX_ROWS);
  });
});
