import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addBlockAction,
  addCompanyAction,
  addGateAction,
  addVehicleAction,
  changeMemberAction,
  createBuildingAction,
  createPassAction,
  deactivateVehicleAction,
  decideRequestAction,
  editVehicleAction,
  importCheckAction,
  importCommitAction,
  inviteAction,
  logoutAction,
  markReadAction,
  registerDeviceAction,
  removeBlockAction,
  renameGateAction,
  resolveIssueAction,
  revokeDeviceAction,
  revokePassAction,
  revokeRequestAction,
  revokeSessionAction,
  saveSettingsAction,
  setStatusAction,
  switchRoleAction,
  updateCompanyAction,
} from '../src/app/actions';
import { BuildingService } from '../src/server/building';
import { FleetService } from '../src/server/fleet';
import { errorText, matchNotice, type Notice } from '../src/server/messages';
import { PassService } from '../src/server/passes';
import { ID, setup, signIn, type Fixture } from './helpers';
import type { AuthContext } from '../src/server/auth/types';

/**
 * The console's forms, from the posted fields to the message on the next page (AC-ALL-6, AC-PPL-6, AC-VEH-6, AC-CO-4).
 * Only the web framework is replaced; the services and the database are the real ones.
 */
const web = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  auth: null as unknown,
  services: null as unknown,
}));
class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect to ${to}`);
  }
}
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    set: (_name: string, value: string) => {
      web.cookie = value;
    },
    get: () => (web.cookie === undefined ? undefined : { value: web.cookie }),
    delete: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock('../src/server/session', () => ({ requireAuth: async () => web.auth }));
vi.mock('../src/server/container', () => ({ services: () => web.services }));

let f: Fixture;
let fleet: FleetService;
let mgr: AuthContext;

/** Posts a form and returns where it went and the message left for that page. */
async function post(
  action: (form: FormData) => Promise<void>,
  fields: Record<string, string>,
): Promise<{ to: URL; notice: Notice }> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ csrf: mgr.csrf, ...fields })) form.set(k, v);
  const e = await action(form).then(
    () => null,
    (x: unknown) => x,
  );
  if (!(e instanceof Redirect)) throw e ?? new Error('the action did not redirect');
  const to = new URL(e.to, 'http://localhost');
  return { to, notice: matchNotice(web.cookie, to.searchParams.get('m') ?? undefined)! };
}

beforeAll(async () => {
  f = await setup();
  fleet = new FleetService(f.db);
  mgr = (await signIn(f, 'mgr.a@example.com')).ctx;
  web.auth = mgr;
  web.services = {
    auth: f.auth,
    fleet,
    building: new BuildingService(f.db),
    passes: new PassService(f.db, f.config.APP_SECRET, 'http://localhost:3000'),
  };
});
afterAll(async () => {
  await f.close();
});

describe('a refused form keeps what was typed and names the problem (AC-ALL-6)', () => {
  const settings = {
    totalBays: '40',
    quotaMode: 'WARN',
    unknownPolicy: 'REQUIRE_APPROVAL',
    escalationMinutes: '5',
    smsAfterMinutes: '2',
    hardTimeoutMinutes: '30',
    autoCloseHours: '18',
    approvalWindowMinutes: '180',
    passDefaultHours: '4',
    passDefaultEntries: '1',
    photoRetentionDays: '30',
    eventRetentionMonths: '12',
  };
  const pass = {
    companyId: ID.companyA1,
    visitorName: 'Asha',
    plate: '',
    email: '',
    phone: '',
    starts: '',
    hours: '4',
    ends: '',
    maxEntries: '1',
  };
  const cases: [
    string,
    (form: FormData) => Promise<void>,
    Record<string, string>,
    form: string,
    problem: string,
  ][] = [
    [
      'vehicle',
      addVehicleAction,
      { plate: 'MH1', ownerName: 'Ravi', vehicleType: 'OTHER', companyId: ID.companyA1 },
      'add',
      'plate_too_short',
    ],
    [
      'company with a name that is taken',
      addCompanyAction,
      { name: 'Brightpath Labs', bayLimit: '3' },
      'add',
      'company_name_in_use',
    ],
    [
      'company with a bad limit',
      addCompanyAction,
      { name: 'New Co', bayLimit: 'many' },
      'add',
      'invalid_bay_limit',
    ],
    [
      'invitation',
      inviteAction,
      { name: 'New Guard', email: 'not-an-address', role: 'guard' },
      'invite',
      'invalid_email',
    ],
    [
      'settings',
      saveSettingsAction,
      { ...settings, eventRetentionMonths: '40' },
      'rules',
      'settings_events',
    ],
    [
      'settings that contradict each other',
      saveSettingsAction,
      { ...settings, escalationMinutes: '10', hardTimeoutMinutes: '10' },
      'rules',
      'invalid_settings',
    ],
    ['pass', createPassAction, { ...pass, hours: '0' }, 'pass', 'pass_bad_hours'],
    [
      'pass that ends before it starts',
      createPassAction,
      { ...pass, starts: '2999-01-02T10:00', ends: '2999-01-01T10:00' },
      'pass',
      'pass_start_far',
    ],
  ];
  for (const [name, action, fields, form, problem] of cases)
    it(name, async () => {
      const { notice } = await post(action, fields);
      expect(notice).toMatchObject({ e: problem, form });
      expect(notice.ok).toBeUndefined();
      expect(notice.values).toMatchObject(fields);
      expect(errorText(problem)).not.toBe(errorText('something_unknown'));
    });

  it('an edited vehicle goes back to its own form', async () => {
    const id = await fleet.addVehicle(mgr, { plate: 'MH14FM0001', companyId: ID.companyA1 });
    const fields = { ownerName: 'x'.repeat(81), vehicleType: 'CAR', validUntil: '2030-01-31' };
    const { to, notice } = await post(editVehicleAction, { id, list: 'q=MH14', ...fields });
    expect(to.pathname).toBe('/vehicles');
    expect(to.searchParams.get('q')).toBe('MH14');
    expect(to.searchParams.get('edit')).toBe(id);
    expect(notice).toMatchObject({ e: 'owner_too_long', form: 'edit', values: fields });
  });

  it('a person who cannot be changed goes back to their own form', async () => {
    const { to, notice } = await post(changeMemberAction, {
      userId: ID.guardA,
      wasRole: 'guard',
      wasCompanyId: '',
      role: 'company_admin',
      companyId: '',
    });
    expect(to.searchParams.get('edit')).toBe(ID.guardA);
    expect(notice).toMatchObject({ e: 'company_required', form: 'member' });
    expect(notice.values).toEqual({ role: 'company_admin', companyId: '' });
  });
});

describe('forms that work', () => {
  it('a vehicle’s owner, type and end date are changed (AC-VEH-6)', async () => {
    const id = await fleet.addVehicle(mgr, { plate: 'MH14FM0002', companyId: ID.companyA1 });
    const { to, notice } = await post(editVehicleAction, {
      id,
      list: 'page=1',
      ownerName: 'Meera',
      vehicleType: 'TWO_WHEELER',
      validUntil: '2030-01-31',
    });
    expect(notice).toMatchObject({ ok: 'saved' });
    expect(to.searchParams.has('edit')).toBe(false);
    expect(await fleet.getVehicle(mgr, id)).toMatchObject({
      ownerName: 'Meera',
      vehicleType: 'TWO_WHEELER',
      validUntil: '2030-01-31',
    });
  });

  it('a company is renamed and gets another limit (AC-CO-4)', async () => {
    const id = await fleet.createCompany(mgr, { name: 'Old Name Co', bayLimit: 3 });
    const { notice } = await post(updateCompanyAction, {
      id,
      wasName: 'Old Name Co',
      wasBayLimit: '3',
      wasStatus: 'ACTIVE',
      name: 'New Name Co',
      bayLimit: '4',
      status: 'ACTIVE',
    });
    expect(notice).toMatchObject({ ok: 'saved' });
    expect((await fleet.listCompanies(mgr)).find((c) => c.id === id)).toMatchObject({
      name: 'New Name Co',
      bayLimit: 4,
      status: 'ACTIVE',
    });
  });

  it('nobody can be invited as a building manager by a building manager (AC-PPL-6)', async () => {
    const { notice } = await post(inviteAction, {
      name: 'Second Manager',
      email: 'second.manager@example.com',
      role: 'building_manager',
    });
    expect(notice).toMatchObject({ e: 'forbidden' });
    const { rows } = await f.admin.query(
      `SELECT 1 FROM "user" WHERE email = 'second.manager@example.com'`,
    );
    expect(rows).toEqual([]);
  });

  it('a pass is made for days from now', async () => {
    const day = (n: number) =>
      new Date(Date.now() + n * 86400_000).toLocaleDateString('en-CA', {
        timeZone: 'Asia/Kolkata',
      });
    const { notice } = await post(createPassAction, {
      companyId: ID.companyA1,
      visitorName: 'Form Visitor',
      starts: `${day(3)}T09:00`,
      hours: '4',
      ends: `${day(5)}T18:00`,
      maxEntries: '2',
    });
    expect(notice).toMatchObject({ ok: 'created' });
    const { rows } = await f.admin.query(
      `SELECT to_char(valid_from AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS a,
              to_char(valid_to AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS b
         FROM visitor_pass WHERE id = $1`,
      [notice.ref],
    );
    expect(rows).toEqual([{ a: `${day(3)} 09:00`, b: `${day(5)} 18:00` }]);
  });
});

describe('a company form that was open for a while', () => {
  const open = async (name: string) => {
    const id = await fleet.createCompany(mgr, { name, bayLimit: 3 });
    const form = {
      id,
      wasName: name,
      wasBayLimit: '3',
      wasStatus: 'ACTIVE',
      name,
      bayLimit: '3',
      status: 'ACTIVE',
    };
    const now = async () => (await fleet.listCompanies(mgr)).find((c) => c.id === id)!;
    return { id, form, now };
  };

  it('saves only what was changed in it, so a suspended company stays suspended', async () => {
    const c = await open('Stale Form Co');
    await fleet.updateCompany(mgr, c.id, { status: 'SUSPENDED', name: 'Stale Form Co 2' });
    const { to, notice } = await post(updateCompanyAction, { ...c.form, bayLimit: '8' });
    expect(notice).toMatchObject({ ok: 'saved' });
    expect(to.searchParams.has('edit')).toBe(false);
    expect(await c.now()).toMatchObject({
      name: 'Stale Form Co 2',
      bayLimit: 8,
      status: 'SUSPENDED',
    });
  });

  it('does not overwrite a value that someone else changed too', async () => {
    const c = await open('Both Changed Co');
    await fleet.updateCompany(mgr, c.id, { bayLimit: 5 });
    const { to, notice } = await post(updateCompanyAction, { ...c.form, bayLimit: '8' });
    expect(notice).toMatchObject({ e: 'company_changed', form: 'edit', values: { bayLimit: '8' } });
    expect(to.searchParams.get('edit')).toBe(c.id);
    expect(await c.now()).toMatchObject({ bayLimit: 5 });
  });

  it('an emptied or odd bay limit is refused and never becomes 0; the form keeps only what was typed', async () => {
    const c = await open('Empty Limit Co');
    for (const bayLimit of ['', ' ', '1e2', '-1', '2.5']) {
      const { to, notice } = await post(updateCompanyAction, { ...c.form, bayLimit });
      expect(notice).toMatchObject({ e: 'invalid_bay_limit', form: 'edit' });
      // the status is not among them: put back into the form, an old one could be saved by the next press
      expect(notice.values).toEqual({ bayLimit });
      expect(to.searchParams.get('edit')).toBe(c.id);
    }
    expect(await c.now()).toMatchObject({ bayLimit: 3 });
    const { notice } = await post(addCompanyAction, { name: 'No Limit Co', bayLimit: '' });
    expect(notice).toMatchObject({ e: 'invalid_bay_limit' });
  });
});

it('an emptied number in the settings is refused, not saved as 0', async () => {
  const building = new BuildingService(f.db);
  const before = await building.getSettings(mgr);
  const fields = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, String(v)]));
  for (const [name, problem] of [
    ['totalBays', 'settings_bays'],
    ['smsAfterMinutes', 'settings_sms'],
  ] as const) {
    const { notice } = await post(saveSettingsAction, { ...fields, [name]: '' });
    expect(notice).toMatchObject({ e: problem, form: 'rules' });
  }
  expect(await building.getSettings(mgr)).toEqual(before);
});

describe('a form from an earlier sign-in says so and keeps what was typed', () => {
  const csrf = 'from-the-session-before';
  const id = ID.companyA1;
  const cases: [string, (form: FormData) => Promise<void>, Record<string, string>, string][] = [
    ['vehicle', addVehicleAction, { plate: 'MH14FM0009' }, '/vehicles'],
    ['vehicle edit', editVehicleAction, { id, ownerName: 'Asha', list: 'q=MH14' }, '/vehicles'],
    ['vehicle off', deactivateVehicleAction, { id, active: '0' }, '/vehicles'],
    ['company', addCompanyAction, { name: 'Late Co', bayLimit: '3' }, '/companies'],
    ['company edit', updateCompanyAction, { id, name: 'Late', bayLimit: '3' }, '/companies'],
    ['invitation', inviteAction, { name: 'Late Guard' }, '/people'],
    ['person', changeMemberAction, { userId: ID.guardA, role: 'guard' }, '/people'],
    ['person off', setStatusAction, { userId: ID.guardA, status: 'DISABLED' }, '/people'],
    ['device', revokeDeviceAction, { id }, '/devices'],
    ['settings', saveSettingsAction, { totalBays: '4' }, '/settings'],
    ['gate', addGateAction, { name: 'Late gate' }, '/settings'],
    ['gate name', renameGateAction, { id, name: 'Late gate' }, '/settings'],
    ['blocklist', addBlockAction, { plate: 'MH14FM0009' }, '/blocklist'],
    ['blocklist off', removeBlockAction, { id }, '/blocklist'],
    ['sync issue', resolveIssueAction, { id }, '/sync'],
    ['answer', decideRequestAction, { id, decision: 'approve' }, '/requests'],
    ['approval off', revokeRequestAction, { id }, '/requests'],
    ['message', markReadAction, { id }, '/inbox'],
    ['pass', createPassAction, { visitorName: 'Late Visitor' }, '/passes'],
    ['pass off', revokePassAction, { id }, '/passes'],
    ['session', revokeSessionAction, { which: 'others' }, '/account'],
    ['sign out', logoutAction, {}, '/account'],
    ['role', switchRoleAction, { role: 'guard' }, '/account'],
  ];
  it.each(cases)('%s', async (_name, action, fields, page) => {
    const { to, notice } = await post(action, { ...fields, csrf });
    expect(to.pathname).toBe(page);
    expect(notice).toMatchObject({ e: 'csrf' });
    if (notice.values) expect(notice.values).toMatchObject(shown(fields));
    expect(await f.auth.listSessions(mgr)).not.toHaveLength(0);
  });
  /** The fields a person typed; ids and old values are not sent back. */
  const shown = (fields: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(fields).filter(([k]) => !['id', 'userId', 'list', 'csrf'].includes(k)),
    );

  it('and the forms that answer in place', async () => {
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('text', 'plate\nMH14FM0009');
    expect(await importCheckAction({}, form)).toEqual({ error: 'csrf' });
    expect(await importCommitAction({}, form)).toEqual({ error: 'csrf' });
    expect(await registerDeviceAction({}, form)).toEqual({ error: 'csrf' });
    expect(await createBuildingAction({}, form)).toMatchObject({ error: 'csrf' });
  });
});
