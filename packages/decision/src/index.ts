/**
 * Decision engine (PRD FR-10). A pure function: facts in, result and reason out. No database, no clock, no network.
 * It runs for entries only; an exit is always accepted (ADR-016).
 */

export type QuotaMode = 'WARN' | 'BLOCK';
export type UnknownPolicy = 'REQUIRE_APPROVAL' | 'ADMIT_AND_FLAG';

export type ReasonCode =
  | 'BLOCKLISTED'
  | 'APPROVED_REQUEST'
  | 'PASS_VALID'
  | 'REG_ACTIVE_OK'
  | 'REG_OVER_LIMIT_WARN'
  | 'REG_OVER_LIMIT_ASK'
  | 'REG_INACTIVE'
  | 'REG_EXPIRED'
  | 'UNKNOWN_ASK'
  | 'UNKNOWN_FLAG';

export interface Facts {
  /** Server time of the decision. */
  now: Date;
  /** Today's date in the building's time zone, `YYYY-MM-DD`. Compared with a vehicle's `validUntil`. */
  today: string;
  plate: string;
  settings: { totalBays: number; quotaMode: QuotaMode; unknownPolicy: UnknownPolicy };
  /** Every vehicle inside the building now: registered, visitors, approved and flagged. */
  buildingInside: number;
  blocklisted: boolean;
  /** The access request the guard named, or the latest one for this plate. */
  request: {
    id: string;
    plate: string;
    status: string;
    consumed: boolean;
    admitUntil: Date;
  } | null;
  /** The visitor pass presented, already matched to this building. */
  pass: {
    id: string;
    status: string;
    validFrom: Date;
    validTo: Date;
    entriesUsed: number;
    maxEntries: number;
    companyActive: boolean;
    /** Null until the pass is bound at its first use. */
    plate: string | null;
  } | null;
  /** The registered vehicle for this plate in this building, with its company's current usage. */
  vehicle: {
    id: string;
    active: boolean;
    /** `YYYY-MM-DD`, inclusive. */
    validUntil: string | null;
    company: { id: string; status: 'ACTIVE' | 'SUSPENDED'; bayLimit: number; inside: number };
  } | null;
}

export type Basis = { kind: 'REQUEST' | 'PASS' | 'VEHICLE'; id: string };

export interface Result {
  outcome: 'ALLOW' | 'ASK' | 'DENY';
  reason: ReasonCode;
  /** Admitted, but a manager should look at it. */
  flagged: boolean;
  /** What the admission rests on, so the event can name it. Null for a denial or an ask. */
  basis: Basis | null;
}

const result = (
  outcome: Result['outcome'],
  reason: ReasonCode,
  flagged: boolean,
  basis: Basis | null,
): Result => ({
  outcome,
  reason,
  flagged,
  basis,
});

/** A total of 0 means "not configured" and is never full. */
const buildingFull = (f: Facts): boolean =>
  f.settings.totalBays > 0 && f.buildingInside >= f.settings.totalBays;

export function decide(f: Facts): Result {
  // 1. The blocklist overrides everything.
  if (f.blocklisted) return result('DENY', 'BLOCKLISTED', false, null);

  // 2. An approved, unused request that has not passed admit_until. A person already decided, so it is never blocked.
  const r = f.request;
  if (r && r.plate === f.plate && r.status === 'APPROVED' && !r.consumed && f.now < r.admitUntil) {
    return result('ALLOW', 'APPROVED_REQUEST', buildingFull(f), { kind: 'REQUEST', id: r.id });
  }

  // 3. A visitor pass: active, inside its window, entries left, company active, plate equal or not yet bound.
  const p = f.pass;
  if (
    p &&
    p.status === 'ACTIVE' &&
    p.companyActive &&
    f.now >= p.validFrom &&
    f.now < p.validTo &&
    p.entriesUsed < p.maxEntries &&
    (p.plate === null || p.plate === f.plate)
  ) {
    return result('ALLOW', 'PASS_VALID', buildingFull(f), { kind: 'PASS', id: p.id });
  }

  // 4. A registered vehicle.
  const v = f.vehicle;
  if (v) {
    const basis: Basis = { kind: 'VEHICLE', id: v.id };
    if (!v.active || v.company.status === 'SUSPENDED')
      return result('ASK', 'REG_INACTIVE', false, null);
    if (v.validUntil !== null && f.today > v.validUntil)
      return result('ASK', 'REG_EXPIRED', false, null);
    const over = v.company.inside >= v.company.bayLimit || buildingFull(f);
    if (!over) return result('ALLOW', 'REG_ACTIVE_OK', false, basis);
    return f.settings.quotaMode === 'WARN'
      ? result('ALLOW', 'REG_OVER_LIMIT_WARN', true, basis)
      : result('ASK', 'REG_OVER_LIMIT_ASK', false, null);
  }

  // 5. An unknown plate.
  if (
    f.settings.unknownPolicy === 'ADMIT_AND_FLAG' &&
    !(f.settings.quotaMode === 'BLOCK' && buildingFull(f))
  ) {
    return result('ALLOW', 'UNKNOWN_FLAG', true, null);
  }
  return result('ASK', 'UNKNOWN_ASK', false, null);
}
