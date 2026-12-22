import { describe, expect, it } from 'vitest';
import { decide, type Facts, type Result } from '../src/index.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const TODAY = '2026-12-22';
const hours = (h: number) => new Date(NOW.getTime() + h * 3600_000);

/** A registered, active vehicle of an active company with room everywhere. Rows override pieces of it. */
function base(): Facts {
  return {
    now: NOW,
    today: TODAY,
    plate: 'MH12AB1234',
    settings: { totalBays: 100, quotaMode: 'WARN', unknownPolicy: 'REQUIRE_APPROVAL' },
    buildingInside: 10,
    blocklisted: false,
    request: null,
    pass: null,
    vehicle: {
      id: 'v1',
      active: true,
      validUntil: null,
      company: { id: 'c1', status: 'ACTIVE', bayLimit: 10, inside: 3 },
    },
  };
}
const unknown = (f: Facts): Facts => ({ ...f, vehicle: null });
const approvedRequest = (over: Partial<NonNullable<Facts['request']>> = {}) => ({
  id: 'r1',
  plate: 'MH12AB1234',
  status: 'APPROVED' as const,
  consumed: false,
  admitUntil: hours(2),
  ...over,
});
const goodPass = (over: Partial<NonNullable<Facts['pass']>> = {}) => ({
  id: 'p1',
  status: 'ACTIVE' as const,
  validFrom: hours(-1),
  validTo: hours(5),
  entriesUsed: 0,
  maxEntries: 1,
  companyActive: true,
  plate: null,
  ...over,
});

type Row = [
  name: string,
  facts: (f: Facts) => Facts,
  expected: Omit<Result, 'basis'> & { basis?: Result['basis'] },
];

const rows: Row[] = [
  // Rule 1: blocklist beats everything
  [
    'blocklisted, otherwise fine',
    (f) => ({ ...f, blocklisted: true }),
    { outcome: 'DENY', reason: 'BLOCKLISTED', flagged: false },
  ],
  [
    'blocklisted with approved request',
    (f) => ({ ...f, blocklisted: true, request: approvedRequest() }),
    { outcome: 'DENY', reason: 'BLOCKLISTED', flagged: false },
  ],
  [
    'blocklisted with valid pass',
    (f) => ({ ...f, blocklisted: true, pass: goodPass() }),
    { outcome: 'DENY', reason: 'BLOCKLISTED', flagged: false },
  ],
  [
    'blocklisted unknown plate',
    (f) => ({ ...unknown(f), blocklisted: true }),
    { outcome: 'DENY', reason: 'BLOCKLISTED', flagged: false },
  ],

  // Rule 2: approved request
  [
    'approved request, unknown plate',
    (f) => ({ ...unknown(f), request: approvedRequest() }),
    {
      outcome: 'ALLOW',
      reason: 'APPROVED_REQUEST',
      flagged: false,
      basis: { kind: 'REQUEST', id: 'r1' },
    },
  ],
  [
    'approved request beats company over limit',
    (f) => ({
      ...f,
      request: approvedRequest(),
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 10 } },
    }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'approved request beats inactive vehicle',
    (f) => ({ ...f, request: approvedRequest(), vehicle: { ...f.vehicle!, active: false } }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'approved request, building one below full',
    (f) => ({ ...unknown(f), request: approvedRequest(), buildingInside: 99 }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'approved request, building exactly full is flagged, never blocked',
    (f) => ({ ...unknown(f), request: approvedRequest(), buildingInside: 100 }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: true },
  ],
  [
    'approved request, building over full is flagged',
    (f) => ({ ...unknown(f), request: approvedRequest(), buildingInside: 101 }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: true },
  ],
  [
    'approved request, BLOCK mode still admits when full',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      request: approvedRequest(),
      buildingInside: 100,
    }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: true },
  ],
  [
    'approved request, total bays not configured (0) never full',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, totalBays: 0 },
      request: approvedRequest(),
      buildingInside: 500,
    }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'request one second before admit_until is valid',
    (f) => ({
      ...unknown(f),
      request: approvedRequest({ admitUntil: new Date(NOW.getTime() + 1000) }),
    }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'request at exactly admit_until is ignored (unknown, so ask)',
    (f) => ({ ...unknown(f), request: approvedRequest({ admitUntil: NOW }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'request after admit_until is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ admitUntil: hours(-1) }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'used request is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ consumed: true }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'used request on a registered vehicle falls to registry',
    (f) => ({ ...f, request: approvedRequest({ consumed: true }) }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'declined request is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ status: 'DECLINED' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'revoked request is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ status: 'REVOKED' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pending request is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ status: 'PENDING' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],

  [
    'approved request for a different plate is ignored',
    (f) => ({ ...unknown(f), request: approvedRequest({ plate: 'MH12ZZ9999' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],

  // Rule 3: visitor pass
  [
    'valid pass, unbound plate',
    (f) => ({ ...unknown(f), pass: goodPass() }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false, basis: { kind: 'PASS', id: 'p1' } },
  ],
  [
    'valid pass, bound to the same plate',
    (f) => ({ ...unknown(f), pass: goodPass({ plate: 'MH12AB1234' }) }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass bound to another plate does not match',
    (f) => ({ ...unknown(f), pass: goodPass({ plate: 'MH12ZZ9999' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pass beats company over limit',
    (f) => ({
      ...f,
      pass: goodPass(),
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 10 } },
    }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass beats expired vehicle',
    (f) => ({ ...f, pass: goodPass(), vehicle: { ...f.vehicle!, validUntil: '2026-01-01' } }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass, building full is flagged',
    (f) => ({ ...unknown(f), pass: goodPass(), buildingInside: 100 }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: true },
  ],
  [
    'pass, building one below full is not flagged',
    (f) => ({ ...unknown(f), pass: goodPass(), buildingInside: 99 }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass of a suspended company does not match',
    (f) => ({ ...unknown(f), pass: goodPass({ companyActive: false }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'revoked pass',
    (f) => ({ ...unknown(f), pass: goodPass({ status: 'REVOKED' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'used pass status',
    (f) => ({ ...unknown(f), pass: goodPass({ status: 'USED' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'expired pass status',
    (f) => ({ ...unknown(f), pass: goodPass({ status: 'EXPIRED' }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pass before its window',
    (f) => ({ ...unknown(f), pass: goodPass({ validFrom: hours(1) }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pass window starts exactly now (inclusive)',
    (f) => ({ ...unknown(f), pass: goodPass({ validFrom: NOW }) }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass window ends exactly now (exclusive)',
    (f) => ({ ...unknown(f), pass: goodPass({ validTo: NOW }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pass after its window',
    (f) => ({ ...unknown(f), pass: goodPass({ validTo: hours(-1) }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'pass with one entry left of three',
    (f) => ({ ...unknown(f), pass: goodPass({ maxEntries: 3, entriesUsed: 2 }) }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
  [
    'pass with no entries left',
    (f) => ({ ...unknown(f), pass: goodPass({ maxEntries: 3, entriesUsed: 3 }) }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'request wins over pass when both are valid',
    (f) => ({ ...unknown(f), request: approvedRequest(), pass: goodPass() }),
    { outcome: 'ALLOW', reason: 'APPROVED_REQUEST', flagged: false },
  ],
  [
    'invalid request, valid pass',
    (f) => ({ ...unknown(f), request: approvedRequest({ consumed: true }), pass: goodPass() }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],

  // Rule 4: registered vehicle
  [
    'registered, under both limits',
    (f) => f,
    {
      outcome: 'ALLOW',
      reason: 'REG_ACTIVE_OK',
      flagged: false,
      basis: { kind: 'VEHICLE', id: 'v1' },
    },
  ],
  [
    'company one below limit',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 9 } } }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'company exactly at limit, WARN',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 10 } } }),
    { outcome: 'ALLOW', reason: 'REG_OVER_LIMIT_WARN', flagged: true },
  ],
  [
    'company one over limit, WARN',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 11 } } }),
    { outcome: 'ALLOW', reason: 'REG_OVER_LIMIT_WARN', flagged: true },
  ],
  [
    'company exactly at limit, BLOCK',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 10 } },
    }),
    { outcome: 'ASK', reason: 'REG_OVER_LIMIT_ASK', flagged: false },
  ],
  [
    'company one over limit, BLOCK',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 11 } },
    }),
    { outcome: 'ASK', reason: 'REG_OVER_LIMIT_ASK', flagged: false },
  ],
  [
    'company one below limit, BLOCK',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 9 } },
    }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'company limit 0 means no bays, WARN',
    (f) => ({
      ...f,
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, bayLimit: 0, inside: 0 } },
    }),
    { outcome: 'ALLOW', reason: 'REG_OVER_LIMIT_WARN', flagged: true },
  ],
  [
    'company limit 0 means no bays, BLOCK',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, bayLimit: 0, inside: 0 } },
    }),
    { outcome: 'ASK', reason: 'REG_OVER_LIMIT_ASK', flagged: false },
  ],
  [
    'building one below full',
    (f) => ({ ...f, buildingInside: 99 }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'building exactly full, WARN',
    (f) => ({ ...f, buildingInside: 100 }),
    { outcome: 'ALLOW', reason: 'REG_OVER_LIMIT_WARN', flagged: true },
  ],
  [
    'building one over full, WARN',
    (f) => ({ ...f, buildingInside: 101 }),
    { outcome: 'ALLOW', reason: 'REG_OVER_LIMIT_WARN', flagged: true },
  ],
  [
    'building exactly full, BLOCK',
    (f) => ({ ...f, settings: { ...f.settings, quotaMode: 'BLOCK' }, buildingInside: 100 }),
    { outcome: 'ASK', reason: 'REG_OVER_LIMIT_ASK', flagged: false },
  ],
  [
    'building full but total bays not configured (0)',
    (f) => ({ ...f, settings: { ...f.settings, totalBays: 0 }, buildingInside: 500 }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'both company and building over, BLOCK',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      buildingInside: 100,
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, inside: 10 } },
    }),
    { outcome: 'ASK', reason: 'REG_OVER_LIMIT_ASK', flagged: false },
  ],
  [
    'inactive vehicle',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, active: false } }),
    { outcome: 'ASK', reason: 'REG_INACTIVE', flagged: false },
  ],
  [
    'suspended company',
    (f) => ({
      ...f,
      vehicle: { ...f.vehicle!, company: { ...f.vehicle!.company, status: 'SUSPENDED' } },
    }),
    { outcome: 'ASK', reason: 'REG_INACTIVE', flagged: false },
  ],
  [
    'suspended company and expired vehicle reports inactive first',
    (f) => ({
      ...f,
      vehicle: {
        ...f.vehicle!,
        validUntil: '2026-01-01',
        company: { ...f.vehicle!.company, status: 'SUSPENDED' },
      },
    }),
    { outcome: 'ASK', reason: 'REG_INACTIVE', flagged: false },
  ],
  [
    'valid until yesterday',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, validUntil: '2026-12-21' } }),
    { outcome: 'ASK', reason: 'REG_EXPIRED', flagged: false },
  ],
  [
    'valid until today is still valid',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, validUntil: TODAY } }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'valid until tomorrow',
    (f) => ({ ...f, vehicle: { ...f.vehicle!, validUntil: '2026-12-23' } }),
    { outcome: 'ALLOW', reason: 'REG_ACTIVE_OK', flagged: false },
  ],
  [
    'expired beats over limit',
    (f) => ({
      ...f,
      settings: { ...f.settings, quotaMode: 'BLOCK' },
      buildingInside: 100,
      vehicle: { ...f.vehicle!, validUntil: '2026-12-21' },
    }),
    { outcome: 'ASK', reason: 'REG_EXPIRED', flagged: false },
  ],

  // Rule 5: unknown plate
  [
    'unknown, REQUIRE_APPROVAL',
    unknown,
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false, basis: null },
  ],
  [
    'unknown, REQUIRE_APPROVAL, building full',
    (f) => ({ ...unknown(f), buildingInside: 100 }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'unknown, ADMIT_AND_FLAG, WARN',
    (f) => ({ ...unknown(f), settings: { ...f.settings, unknownPolicy: 'ADMIT_AND_FLAG' } }),
    { outcome: 'ALLOW', reason: 'UNKNOWN_FLAG', flagged: true },
  ],
  [
    'unknown, ADMIT_AND_FLAG, WARN, building full',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, unknownPolicy: 'ADMIT_AND_FLAG' },
      buildingInside: 100,
    }),
    { outcome: 'ALLOW', reason: 'UNKNOWN_FLAG', flagged: true },
  ],
  [
    'unknown, ADMIT_AND_FLAG, BLOCK, building one below full',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, unknownPolicy: 'ADMIT_AND_FLAG', quotaMode: 'BLOCK' },
      buildingInside: 99,
    }),
    { outcome: 'ALLOW', reason: 'UNKNOWN_FLAG', flagged: true },
  ],
  [
    'unknown, ADMIT_AND_FLAG, BLOCK, building full asks',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, unknownPolicy: 'ADMIT_AND_FLAG', quotaMode: 'BLOCK' },
      buildingInside: 100,
    }),
    { outcome: 'ASK', reason: 'UNKNOWN_ASK', flagged: false },
  ],
  [
    'unknown, ADMIT_AND_FLAG, BLOCK, total bays not configured',
    (f) => ({
      ...unknown(f),
      settings: {
        ...f.settings,
        unknownPolicy: 'ADMIT_AND_FLAG',
        quotaMode: 'BLOCK',
        totalBays: 0,
      },
      buildingInside: 500,
    }),
    { outcome: 'ALLOW', reason: 'UNKNOWN_FLAG', flagged: true },
  ],
  [
    'unknown with ADMIT_AND_FLAG but valid pass uses the pass',
    (f) => ({
      ...unknown(f),
      settings: { ...f.settings, unknownPolicy: 'ADMIT_AND_FLAG' },
      pass: goodPass(),
    }),
    { outcome: 'ALLOW', reason: 'PASS_VALID', flagged: false },
  ],
];

describe('decide', () => {
  it('has at least 60 table rows', () => {
    expect(rows.length).toBeGreaterThanOrEqual(60);
  });

  it.each(rows)('%s', (_name, mutate, expected) => {
    const got = decide(mutate(base()));
    expect({ outcome: got.outcome, reason: got.reason, flagged: got.flagged }).toEqual({
      outcome: expected.outcome,
      reason: expected.reason,
      flagged: expected.flagged,
    });
    if (expected.basis !== undefined) expect(got.basis).toEqual(expected.basis);
  });

  it('reports no basis for a denial or an ask', () => {
    expect(decide({ ...base(), blocklisted: true }).basis).toBeNull();
    expect(decide(unknown(base())).basis).toBeNull();
  });

  it('does not change its input', () => {
    const f = base();
    const copy = structuredClone(f);
    decide(f);
    expect(f).toEqual(copy);
  });
});
