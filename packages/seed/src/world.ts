import { Rng } from './prng';
import { generateBhPlate, generatePlate, lookAlikeOf } from './plates';

/** Everything is invented. See docs/06-synthetic-data-plan.md for the rules this file keeps. */
const GIVEN = [
  'Aarav',
  'Diya',
  'Kabir',
  'Meera',
  'Rohan',
  'Ishita',
  'Vihaan',
  'Anaya',
  'Arjun',
  'Kiara',
  'Reyansh',
  'Saanvi',
  'Dev',
  'Navya',
  'Yash',
  'Tara',
];
const FAMILY = [
  'Sharma',
  'Iyer',
  'Kulkarni',
  'Nair',
  'Gill',
  'Bose',
  'Mehta',
  'Rao',
  'Pillai',
  'Desai',
  'Menon',
  'Joshi',
  'Chopra',
  'Reddy',
];
const NAME_A = [
  'Brightpath',
  'Northwind',
  'Cobalt',
  'Ironleaf',
  'Quillfeather',
  'Harborlight',
  'Marigold',
  'Tidewater',
  'Larkspur',
  'Copperfield',
  'Saltmarsh',
  'Fernhollow',
];
const NAME_B = [
  'Labs',
  'Traders',
  'Works',
  'Analytics',
  'Logistics',
  'Studio',
  'Partners',
  'Systems',
];
const TYPES = ['CAR', 'CAR', 'CAR', 'TWO_WHEELER', 'TWO_WHEELER', 'OTHER'] as const;

export type Role = 'building_manager' | 'company_admin' | 'guard';
export interface WorldUser {
  id: string;
  email: string;
  displayName: string;
  /** Deliberately invalid: +91 followed by 0 to 5, which no real mobile number starts with. */
  phone: string;
  role: Role;
  companyId: string | null;
}
export interface WorldVehicle {
  id: string;
  companyId: string;
  plate: string;
  ownerName: string;
  vehicleType: 'CAR' | 'TWO_WHEELER' | 'OTHER';
  active: boolean;
  /** ISO date or null. */
  validUntil: string | null;
}
export interface TestWorld {
  organisation: { id: string; name: string };
  building: { id: string; name: string; totalBays: number };
  gates: { id: string; name: string }[];
  companies: {
    id: string;
    name: string;
    bayLimit: number;
    status: 'ACTIVE' | 'SUSPENDED';
    vehicleCount: number;
  }[];
  users: WorldUser[];
  vehicles: WorldVehicle[];
}

export interface WorldOptions {
  companies?: number;
  /** Vehicles in the building across all companies. */
  vehicles?: number;
  /** "Today" for expiry dates, so a fixed seed is stable. */
  today?: string;
}

export function generateTestWorld(seed: number, opts: WorldOptions = {}): TestWorld {
  const rng = new Rng(seed);
  const nCompanies = Math.min(opts.companies ?? 5, NAME_A.length);
  const nVehicles = opts.vehicles ?? 60;
  const today = new Date(`${opts.today ?? '2026-12-21'}T00:00:00Z`);
  const addDays = (d: number) =>
    new Date(today.getTime() + d * 86_400_000).toISOString().slice(0, 10);

  const organisation = { id: rng.uuid(), name: 'Meridian Estates (synthetic)' };
  const building = { id: rng.uuid(), name: 'Tower A (synthetic)', totalBays: 120 };
  const gates = [
    { id: rng.uuid(), name: 'Main gate' },
    { id: rng.uuid(), name: 'Basement ramp' },
  ];

  const prefixes = [...NAME_A].sort(() => rng.next() - 0.5).slice(0, nCompanies);
  const companies: TestWorld['companies'] = prefixes.map((p, i) => ({
    id: rng.uuid(),
    name: `${p} ${rng.pick(NAME_B)}`,
    bayLimit: [20, 12, 8, 6, 10, 4, 5, 9, 7, 3, 2, 15][i % 12]!,
    status: i === nCompanies - 1 && nCompanies > 3 ? 'SUSPENDED' : 'ACTIVE',
    vehicleCount: 0,
  }));

  let n = 0;
  const person = (): { name: string; slug: string } => {
    const g = rng.pick(GIVEN);
    const f = rng.pick(FAMILY);
    n += 1;
    return { name: `${g} ${f}`, slug: `${g}.${f}.${n}`.toLowerCase() };
  };
  const phone = () => `+91${rng.int(0, 5)}${String(rng.int(0, 999_999_999)).padStart(9, '0')}`;
  const users: WorldUser[] = [];
  const add = (role: Role, companyId: string | null) => {
    const p = person();
    users.push({
      id: rng.uuid(),
      email: `${p.slug}@example.com`,
      displayName: p.name,
      phone: phone(),
      role,
      companyId,
    });
  };
  add('building_manager', null);
  add('guard', null);
  add('guard', null);
  for (const c of companies) add('company_admin', c.id);

  // Vehicles: one company sits exactly at its limit, one is over it, the rest are spread out.
  const share = companies.map((c, i) => (i === 0 ? c.bayLimit : i === 1 ? c.bayLimit + 2 : 0));
  let remaining = nVehicles - share.reduce((a, b) => a + b, 0);
  for (let i = 0; remaining > 0; i = (i + 1) % companies.length) {
    if (i < 2) continue;
    share[i] = (share[i] ?? 0) + 1;
    remaining--;
  }
  const used = new Set<string>();
  const unique = (make: () => string): string => {
    for (;;) {
      const p = make();
      if (!used.has(p)) {
        used.add(p);
        return p;
      }
    }
  };
  const vehicles: WorldVehicle[] = [];
  companies.forEach((c, i) => {
    for (let k = 0; k < (share[i] ?? 0); k++) {
      const roll = rng.next();
      const plate = unique(() => (rng.chance(0.06) ? generateBhPlate(rng) : generatePlate(rng)));
      vehicles.push({
        id: rng.uuid(),
        companyId: c.id,
        plate,
        ownerName: person().name,
        vehicleType: rng.pick(TYPES),
        active: roll > 0.08,
        validUntil:
          roll < 0.04 ? addDays(-rng.int(5, 60)) : roll < 0.3 ? addDays(rng.int(30, 400)) : null,
      });
      c.vehicleCount++;
    }
  });
  // A few deliberate look-alike pairs across two companies, for the near-match checks.
  for (let k = 0; k < 3 && vehicles.length > 6; k++) {
    const base = vehicles[k]!;
    const twin = lookAlikeOf(base.plate);
    const other = companies[(k + 1) % companies.length]!;
    if (twin && !used.has(twin) && /^[A-Z0-9]{6,12}$/.test(twin)) {
      used.add(twin);
      vehicles.push({
        id: rng.uuid(),
        companyId: other.id,
        plate: twin,
        ownerName: person().name,
        vehicleType: 'CAR',
        active: true,
        validUntil: null,
      });
      other.vehicleCount++;
    }
  }
  return { organisation, building, gates, companies, users, vehicles };
}
