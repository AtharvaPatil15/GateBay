import { Rng } from './prng';
import { generatePlate } from './plates';
import type { TestWorld, WorldVehicle } from './world';

/**
 * Two days of life for a demo building. Times are "minutes ago", so the database places them against its own clock
 * and nothing can land in the future. Events, cars inside and requests agree with each other by construction.
 */
export interface StoryEvent {
  id: string;
  plate: string;
  direction: 'IN' | 'OUT';
  result: 'ALLOWED' | 'ALLOWED_FLAGGED' | 'DENIED' | 'TURNED_AWAY';
  reason: string;
  minutesAgo: number;
  gateId: string;
  companyId: string | null;
  /** True for a registered car: it uses one of its company's bays. */
  counted: boolean;
  vehicleId: string | null;
  passId: string | null;
  requestId: string | null;
  /** The car has not left: this entry is why it is inside. */
  stillInside: boolean;
}
export interface StoryRequest {
  id: string;
  companyId: string;
  plate: string;
  purpose: string;
  status: 'APPROVED' | 'DECLINED' | 'EXPIRED';
  minutesAgo: number;
  decidedMinutesAgo: number | null;
  usedMinutesAgo: number | null;
}
export interface StoryPass {
  id: string;
  companyId: string;
  visitorName: string;
  plate: string;
  /** Negative: starts or ends that many minutes from now. */
  fromMinutesAgo: number;
  toMinutesAgo: number;
  maxEntries: number;
  entriesUsed: number;
}
export interface DemoStory {
  events: StoryEvent[];
  /** Requests that are over. */
  requests: StoryRequest[];
  /** The car at the gate now. The app asks for it the ordinary way, so its messages and links are real. */
  waiting: { companyId: string; plate: string; purpose: string };
  passes: StoryPass[];
  blocklist: { plate: string; reason: string; minutesAgo: number }[];
}

const INSIDE = 14;
const OVER = 5; // cars of the second company inside, one more than its bays
const HOUR = 60;

/**
 * Adds the story to a world and sets two bay limits to match it: the second company is one car over its limit, the
 * third exactly at it. `keepOut` are plates the visitor will be told to use, so they must not be inside already.
 */
export function addDemoStory(
  world: TestWorld,
  seed: number,
  keepOut: readonly string[],
): DemoStory {
  const rng = new Rng(seed ^ 0x5eed);
  const [roomy, over, full, small] = world.companies.filter((c) => c.status === 'ACTIVE');
  if (!roomy || !over || !full || !small) throw new Error('the demo story needs four companies');
  const avoid = new Set([...keepOut, ...world.vehicles.map((v) => v.plate)]);
  const stranger = (): string => {
    for (;;) {
      const p = generatePlate(rng);
      if (!avoid.has(p)) {
        avoid.add(p);
        return p;
      }
    }
  };
  const carsOf = (companyId: string): WorldVehicle[] =>
    world.vehicles.filter(
      (v) => v.companyId === companyId && v.active && !keepOut.includes(v.plate),
    );
  // The two small companies own two cars each: make sure one of them may come in.
  for (const c of [full, small]) {
    const first = world.vehicles.find((v) => v.companyId === c.id);
    if (first && carsOf(c.id).length === 0)
      Object.assign(first, { active: true, validUntil: null });
  }
  const gate = () => (rng.chance(0.75) ? world.gates[0]! : world.gates[1]!).id;

  const events: StoryEvent[] = [];
  const add = (e: Partial<StoryEvent> & Pick<StoryEvent, 'plate' | 'minutesAgo'>) =>
    events.push({
      id: rng.uuid(),
      direction: 'IN',
      result: 'ALLOWED',
      reason: 'REG_ACTIVE_OK',
      gateId: gate(),
      companyId: null,
      counted: false,
      vehicleId: null,
      passId: null,
      requestId: null,
      stillInside: false,
      ...e,
    });
  const enter = (v: WorldVehicle, minutesAgo: number, more: Partial<StoryEvent> = {}) =>
    add({
      plate: v.plate,
      minutesAgo,
      companyId: v.companyId,
      counted: true,
      vehicleId: v.id,
      ...more,
    });
  const leave = (plate: string, minutesAgo: number, companyId: string | null, counted: boolean) =>
    add({ plate, minutesAgo, direction: 'OUT', reason: 'EXIT', companyId, counted });

  // Yesterday: cars that came for the day and left. Everyone is gone 19 hours ago, before the overstay arrives.
  const yesterday = [
    ...carsOf(roomy.id).slice(-8),
    ...carsOf(over.id).slice(-3),
    ...carsOf(full.id).slice(0, 1),
    ...carsOf(small.id).slice(0, 1),
  ];
  for (const v of yesterday) {
    const came = rng.int(27 * HOUR, 32 * HOUR);
    enter(v, came);
    leave(v.plate, rng.int(19 * HOUR, 25 * HOUR), v.companyId, true);
  }

  // Inside now: a visitor on a pass, a visitor a company approved, and registered cars up to the total.
  const passCar = stranger();
  const approvedCar = stranger();
  const overCars = carsOf(over.id).slice(0, OVER);
  const fullCars = carsOf(full.id).slice(0, 2);
  const smallCars = carsOf(small.id).slice(0, 2);
  const others = 2 + overCars.length + fullCars.length + smallCars.length;
  const roomyCars = carsOf(roomy.id).slice(0, INSIDE - others);
  over.bayLimit = Math.max(overCars.length - 1, 1);
  full.bayLimit = Math.max(fullCars.length, 1);
  roomyCars.forEach((v, i) =>
    // The first one came in 13 hours ago: an overstay (12 h), still hours away from the automatic close (18 h).
    enter(v, i === 0 ? 13 * HOUR : rng.int(40, 8 * HOUR), { stillInside: true }),
  );
  overCars.forEach((v, i) => {
    const last = i === overCars.length - 1 && i >= over.bayLimit;
    enter(v, last ? 25 : rng.int(HOUR, 8 * HOUR), {
      stillInside: true,
      ...(last ? { result: 'ALLOWED_FLAGGED' as const, reason: 'REG_OVER_LIMIT_WARN' } : {}),
    });
  });
  for (const v of [...fullCars, ...smallCars])
    enter(v, rng.int(50, 7 * HOUR), { stillInside: true });

  const passes: StoryPass[] = [
    {
      id: rng.uuid(),
      companyId: small.id,
      visitorName: 'Nisha Verma',
      plate: passCar,
      fromMinutesAgo: 5 * HOUR,
      toMinutesAgo: -7 * HOUR,
      maxEntries: 2,
      entriesUsed: 1,
    },
    {
      id: rng.uuid(),
      companyId: roomy.id,
      visitorName: 'Imran Sheikh',
      plate: stranger(),
      fromMinutesAgo: HOUR,
      toMinutesAgo: -26 * HOUR,
      maxEntries: 1,
      entriesUsed: 0,
    },
  ];
  add({
    plate: passCar,
    minutesAgo: 95,
    reason: 'PASS_VALID',
    companyId: small.id,
    passId: passes[0]!.id,
    stillInside: true,
  });

  const declinedCar = stranger();
  const waiting = { companyId: small.id, plate: stranger(), purpose: 'Delivery' };
  const requests: StoryRequest[] = [
    {
      id: rng.uuid(),
      companyId: roomy.id,
      plate: approvedCar,
      purpose: 'Client visit',
      status: 'APPROVED',
      minutesAgo: 156,
      decidedMinutesAgo: 153,
      usedMinutesAgo: 151,
    },
    {
      id: rng.uuid(),
      companyId: over.id,
      plate: declinedCar,
      purpose: 'Meeting',
      status: 'DECLINED',
      minutesAgo: 5 * HOUR,
      decidedMinutesAgo: 5 * HOUR - 4,
      usedMinutesAgo: null,
    },
    {
      id: rng.uuid(),
      companyId: full.id,
      plate: stranger(),
      purpose: 'Interview',
      status: 'EXPIRED',
      minutesAgo: 27 * HOUR,
      decidedMinutesAgo: null,
      usedMinutesAgo: null,
    },
  ];
  add({
    plate: approvedCar,
    minutesAgo: 151,
    reason: 'APPROVED_REQUEST',
    companyId: roomy.id,
    requestId: requests[0]!.id,
    stillInside: true,
  });
  add({
    plate: declinedCar,
    minutesAgo: 5 * HOUR - 6,
    result: 'TURNED_AWAY',
    reason: 'MANUAL_REFUSAL',
  });

  const banned = stranger();
  add({ plate: banned, minutesAgo: 3 * HOUR + 10, result: 'DENIED', reason: 'BLOCKLISTED' });

  events.sort((a, b) => b.minutesAgo - a.minutesAgo);
  return {
    events,
    requests,
    waiting,
    passes,
    blocklist: [
      {
        plate: banned,
        reason: 'Left without paying for damage to the barrier',
        minutesAgo: 46 * HOUR,
      },
    ],
  };
}
