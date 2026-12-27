import { plainInSandbox } from './demo-text';
import { appendAudit, dbErrorCode, type Db, type Prisma, type Tx } from '@gatebay/db';
import {
  AppError,
  conflict,
  forbidden,
  invalid,
  normalisePlate,
  notFound,
  parseCsv,
  type CsvLine,
} from '@gatebay/shared';
import { z } from 'zod';
import { toTenant, type AuthContext } from './auth/types';

export const CSV_MAX_BYTES = 1_000_000;
export const CSV_MAX_ROWS = 2000;
const IMPORT_MINUTES = 60;
const VEHICLE_TYPES = ['CAR', 'TWO_WHEELER', 'OTHER'] as const;

const ownerName = z.string().trim().max(80).optional().nullable();
const validUntil = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) =>
      !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
      new Date(`${d}T00:00:00Z`).toISOString().startsWith(d),
    'bad date',
  )
  .optional()
  .nullable();
const vehicleInput = z.object({
  plate: z.string(),
  ownerName,
  vehicleType: z.enum(VEHICLE_TYPES).default('CAR'),
  validUntil,
  companyId: z.string().uuid().optional(),
});
const vehiclePatch = z.object({
  ownerName,
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
  validUntil,
  active: z.boolean().optional(),
});
const companyInput = z.object({
  name: z.string().trim().min(1).max(80),
  bayLimit: z.number().int().min(0).max(100_000),
});
const companyPatch = companyInput
  .partial()
  .extend({ status: z.enum(['ACTIVE', 'SUSPENDED']).optional() });
type CompanyPatch = z.infer<typeof companyPatch>;

/** A suspended company cannot register vehicles through its own admin; the building manager still can (known issue 19). */
async function assertCompanyOpen(tx: Tx, auth: AuthContext, companyId: string): Promise<void> {
  if (auth.role !== 'company_admin') return;
  const c = await tx.company.findFirst({ where: { id: companyId }, select: { status: true } });
  if (c?.status === 'SUSPENDED') throw invalid('company_suspended');
}

function requireOperator(auth: AuthContext): string {
  if (!auth.buildingId || (auth.role !== 'building_manager' && auth.role !== 'company_admin'))
    throw forbidden();
  return auth.buildingId;
}
function requireManager(auth: AuthContext): string {
  if (!auth.buildingId || auth.role !== 'building_manager') throw forbidden();
  return auth.buildingId;
}

/** Company names are unique within a building. */
function nameTaken(e: unknown): never {
  if (dbErrorCode(e) === '23505') throw conflict('company_name_in_use');
  throw e;
}

export interface CsvRowOk {
  line: number;
  plate: string;
  ownerName: string | null;
  vehicleType: (typeof VEHICLE_TYPES)[number];
  validUntil: string | null;
}
export interface CsvRowBad {
  line: number;
  reason: string;
  plate?: string;
}

/** Pure part of the import: turns the file text into accepted and rejected rows. */
export function checkCsv(text: string): { accepted: CsvRowOk[]; rejected: CsvRowBad[] } {
  if (new TextEncoder().encode(text).length > CSV_MAX_BYTES) throw invalid('csv_too_large');
  // A NUL means a binary or UTF-16 file; the database could not store it either.
  if (text.includes('\u0000')) throw invalid('csv_unreadable');
  let rows: CsvLine[];
  try {
    rows = parseCsv(text, { maxRows: CSV_MAX_ROWS + 1 });
  } catch (e) {
    throw invalid(e instanceof RangeError ? 'csv_too_many_rows' : 'csv_unreadable');
  }
  const header = (rows[0]?.cells ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const iPlate = col('plate');
  if (iPlate < 0) throw invalid('csv_missing_plate_column');
  // The screen says owner and type; the longer column names are accepted too.
  const either = (a: string, b: string) => (col(a) >= 0 ? col(a) : col(b));
  const iOwner = either('owner', 'owner_name');
  const iType = either('type', 'vehicle_type');
  const iUntil = col('valid_until');
  const accepted: CsvRowOk[] = [];
  const rejected: CsvRowBad[] = [];
  const seen = new Set<string>();
  rows.slice(1).forEach(({ line, cells: r }) => {
    const raw = r[iPlate] ?? '';
    const p = normalisePlate(raw);
    if (!p.ok) return void rejected.push({ line, reason: `plate_${p.reason}` });
    if (seen.has(p.plate))
      return void rejected.push({ line, reason: 'duplicate_in_file', plate: p.plate });
    const owner = iOwner >= 0 ? (r[iOwner] ?? '').trim() : '';
    if (owner.length > 80)
      return void rejected.push({ line, reason: 'owner_too_long', plate: p.plate });
    const typeRaw = iType >= 0 ? (r[iType] ?? '').trim().toUpperCase().replace(/[ -]/g, '_') : '';
    const type =
      typeRaw === ''
        ? 'CAR'
        : (VEHICLE_TYPES as readonly string[]).includes(typeRaw)
          ? (typeRaw as CsvRowOk['vehicleType'])
          : null;
    if (!type) return void rejected.push({ line, reason: 'bad_vehicle_type', plate: p.plate });
    const until = iUntil >= 0 ? (r[iUntil] ?? '').trim() : '';
    if (until !== '' && !validUntil.safeParse(until).success)
      return void rejected.push({ line, reason: 'bad_date', plate: p.plate });
    seen.add(p.plate);
    accepted.push({
      line,
      plate: p.plate,
      ownerName: owner || null,
      vehicleType: type,
      validUntil: until || null,
    });
  });
  return { accepted, rejected };
}

export class FleetService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------ companies

  async listCompanies(auth: AuthContext) {
    if (!auth.buildingId) throw forbidden();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const companies = await tx.company.findMany({
        select: { id: true, name: true, bay_limit: true, status: true },
        orderBy: { name: 'asc' },
      });
      const counts = await tx.vehicle.groupBy({
        by: ['company_id'],
        where: { active: true },
        _count: { _all: true },
      });
      const inside = await tx.company_occupancy.findMany({
        select: { company_id: true, inside_count: true },
      });
      return companies.map((c) => ({
        id: c.id,
        name: c.name,
        bayLimit: c.bay_limit,
        status: c.status,
        vehicles: counts.find((x) => x.company_id === c.id)?._count._all ?? 0,
        inside: inside.find((x) => x.company_id === c.id)?.inside_count ?? 0,
      }));
    });
  }

  async createCompany(auth: AuthContext, input: { name: string; bayLimit: number }) {
    const buildingId = requireManager(auth);
    const p = companyInput.safeParse(input);
    if (!p.success)
      throw invalid(
        'invalid_company',
        p.error.issues.map((i) => i.path.join('.')),
      );
    plainInSandbox(auth.sandbox, p.data.name, 'invalid_company');
    return this.db
      .withContext(toTenant(auth), async (tx) => {
        const c = await tx.company.create({
          data: { building_id: buildingId, name: p.data.name, bay_limit: p.data.bayLimit },
          select: { id: true },
        });
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId,
          action: 'company.created',
          subjectType: 'company',
          subjectId: c.id,
          detail: { bayLimit: p.data.bayLimit },
        });
        return c.id;
      })
      .catch(nameTaken);
  }

  /** `was` is what the person saw. When the company no longer has those values, nothing is changed. */
  async updateCompany(auth: AuthContext, id: string, patch: CompanyPatch, was: CompanyPatch = {}) {
    const buildingId = requireManager(auth);
    const p = companyPatch.safeParse(patch);
    if (!p.success)
      throw invalid(
        'invalid_company',
        p.error.issues.map((i) => i.path.join('.')),
      );
    const seen = companyPatch.safeParse(was);
    if (!seen.success) throw conflict('company_changed');
    if (p.data.name !== undefined) plainInSandbox(auth.sandbox, p.data.name, 'invalid_company');
    await this.db
      .withContext(toTenant(auth), async (tx) => {
        const columns = (c: CompanyPatch) => ({
          ...(c.name !== undefined && { name: c.name }),
          ...(c.bayLimit !== undefined && { bay_limit: c.bayLimit }),
          ...(c.status && { status: c.status }),
        });
        const r = await tx.company.updateMany({
          where: { id, ...columns(seen.data) },
          data: columns(p.data),
        });
        if (r.count === 0) {
          if (await tx.company.findFirst({ where: { id }, select: { id: true } }))
            throw conflict('company_changed');
          throw notFound();
        }
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId,
          action: 'company.updated',
          subjectType: 'company',
          subjectId: id,
          detail: { fields: Object.keys(p.data).join(',') },
        });
      })
      .catch(nameTaken);
  }

  // ------------------------------------------------------------ vehicles

  async listVehicles(
    auth: AuthContext,
    q: {
      search?: string;
      companyId?: string;
      includeInactive?: boolean;
      page?: number;
      pageSize?: number;
    } = {},
  ) {
    if (!auth.buildingId) throw forbidden();
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
    const page = Math.max(q.page ?? 1, 1);
    // The database refuses a NUL character; replaced, the search simply matches nothing.
    const search = (q.search ?? '').replaceAll('\u0000', '\uFFFD').trim().slice(0, 40);
    const plateBits = search.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const where = {
      ...(q.includeInactive ? {} : { active: true }),
      ...(q.companyId ? { company_id: q.companyId } : {}),
      ...(search
        ? {
            OR: [
              ...(plateBits ? [{ plate_norm: { contains: plateBits } }] : []),
              { owner_name: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    return this.db.withContext(toTenant(auth), async (tx) => {
      const [rows, total] = await Promise.all([
        tx.vehicle.findMany({
          where,
          orderBy: [{ plate_norm: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true,
            plate_norm: true,
            owner_name: true,
            vehicle_type: true,
            active: true,
            valid_until: true,
            company: { select: { id: true, name: true } },
          },
        }),
        tx.vehicle.count({ where }),
      ]);
      return {
        total,
        page,
        pageSize,
        rows: rows.map((v) => ({
          id: v.id,
          plate: v.plate_norm,
          ownerName: v.owner_name,
          vehicleType: v.vehicle_type,
          active: v.active,
          validUntil: v.valid_until ? v.valid_until.toISOString().slice(0, 10) : null,
          company: v.company,
        })),
      };
    });
  }

  /** One vehicle the caller may see, for the edit form; null for anything else. */
  async getVehicle(auth: AuthContext, id: string) {
    requireOperator(auth);
    if (!z.string().uuid().safeParse(id).success) return null;
    const v = await this.db.withContext(toTenant(auth), (tx) =>
      tx.vehicle.findFirst({
        where: { id },
        select: {
          id: true,
          plate_norm: true,
          owner_name: true,
          vehicle_type: true,
          valid_until: true,
        },
      }),
    );
    return v
      ? {
          id: v.id,
          plate: v.plate_norm,
          ownerName: v.owner_name,
          vehicleType: v.vehicle_type,
          validUntil: v.valid_until ? v.valid_until.toISOString().slice(0, 10) : null,
        }
      : null;
  }

  async addVehicle(auth: AuthContext, input: z.input<typeof vehicleInput>) {
    const buildingId = requireOperator(auth);
    const p = vehicleInput.safeParse(input);
    if (!p.success)
      throw invalid(
        'invalid_vehicle',
        p.error.issues.map((i) => i.path.join('.')),
      );
    const plate = normalisePlate(p.data.plate);
    if (!plate.ok) throw invalid(`plate_${plate.reason}`);
    // A company admin always works for their own company, whatever the request says.
    const companyId = auth.role === 'company_admin' ? auth.companyId : (p.data.companyId ?? null);
    if (!companyId) throw invalid('company_required');
    try {
      return await this.db.withContext(toTenant(auth), async (tx) => {
        await assertCompanyOpen(tx, auth, companyId);
        const v = await tx.vehicle.create({
          data: {
            building_id: buildingId,
            company_id: companyId,
            plate_norm: plate.plate,
            owner_name: p.data.ownerName || null,
            vehicle_type: p.data.vehicleType,
            valid_until: p.data.validUntil ? new Date(`${p.data.validUntil}T00:00:00Z`) : null,
          },
          select: { id: true },
        });
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId,
          action: 'vehicle.added',
          subjectType: 'vehicle',
          subjectId: v.id,
          detail: { companyId },
        });
        return v.id;
      });
    } catch (e) {
      this.mapVehicleError(e);
      throw e;
    }
  }

  async updateVehicle(auth: AuthContext, id: string, patch: z.input<typeof vehiclePatch>) {
    const buildingId = requireOperator(auth);
    const p = vehiclePatch.safeParse(patch);
    if (!p.success)
      throw invalid(
        'invalid_vehicle',
        p.error.issues.map((i) => i.path.join('.')),
      );
    try {
      await this.db.withContext(toTenant(auth), async (tx) => {
        const r = await tx.vehicle.updateMany({
          where: { id },
          data: {
            ...(p.data.ownerName !== undefined && { owner_name: p.data.ownerName || null }),
            ...(p.data.vehicleType && { vehicle_type: p.data.vehicleType }),
            ...(p.data.validUntil !== undefined && {
              valid_until: p.data.validUntil ? new Date(`${p.data.validUntil}T00:00:00Z`) : null,
            }),
            ...(p.data.active !== undefined && { active: p.data.active }),
          },
        });
        if (r.count === 0) throw notFound();
        const action =
          p.data.active === false
            ? 'vehicle.deactivated'
            : p.data.active === true
              ? 'vehicle.reactivated'
              : 'vehicle.updated';
        await appendAudit(tx, {
          actorKind: 'USER',
          actorId: auth.userId,
          buildingId,
          action,
          subjectType: 'vehicle',
          subjectId: id,
        });
      });
    } catch (e) {
      this.mapVehicleError(e);
      throw e;
    }
  }

  private mapVehicleError(e: unknown): void {
    if (e instanceof AppError) throw e;
    const code = dbErrorCode(e);
    if (code === '23505')
      throw conflict('plate_in_use', 'This plate is already registered in the building');
    if (code === '42501' || code === '23503') throw forbidden();
  }

  // ------------------------------------------------------------ CSV import: dry run, then commit

  async csvDryRun(auth: AuthContext, input: { text: string; companyId?: string }) {
    const buildingId = requireOperator(auth);
    const companyId = auth.role === 'company_admin' ? auth.companyId : (input.companyId ?? null);
    if (!companyId) throw invalid('company_required');
    const { accepted, rejected } = checkCsv(input.text);
    return this.db.withContext(toTenant(auth), async (tx) => {
      await assertCompanyOpen(tx, auth, companyId);
      // Rows for plates this person can already see as registered are flagged now. A company admin cannot see
      // other companies' vehicles, so those collide at commit and are counted as skipped, without saying whose.
      const existing = new Set(
        (
          await tx.vehicle.findMany({
            where: { active: true, plate_norm: { in: accepted.map((a) => a.plate) } },
            select: { plate_norm: true },
          })
        ).map((v) => v.plate_norm),
      );
      const ok = accepted.filter((a) => !existing.has(a.plate));
      const bad = [
        ...rejected,
        ...accepted
          .filter((a) => existing.has(a.plate))
          .map((a) => ({ line: a.line, reason: 'already_registered', plate: a.plate })),
      ].sort((x, y) => x.line - y.line);
      const row = await tx.csv_import.create({
        data: {
          building_id: buildingId,
          company_id: companyId,
          created_by: auth.userId,
          rows_accepted: ok as unknown as Prisma.InputJsonValue,
          rows_rejected: bad.slice(0, 500) as unknown as Prisma.InputJsonValue,
          expires_at: new Date(this.now().getTime() + IMPORT_MINUTES * 60_000),
        },
        select: { id: true, expires_at: true },
      });
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId,
        action: 'vehicle.csv_checked',
        subjectType: 'csv_import',
        subjectId: row.id,
        detail: { accepted: ok.length, rejected: bad.length },
      });
      return {
        importId: row.id,
        expiresAt: row.expires_at,
        accepted: ok.length,
        rejectedCount: bad.length,
        rejected: bad.slice(0, 50),
      };
    });
  }

  /** One conditional update decides who commits; a second click, a replay or an expired check inserts nothing. */
  async csvCommit(auth: AuthContext, importId: string) {
    const buildingId = requireOperator(auth);
    if (!z.string().uuid().safeParse(importId).success) throw notFound();
    return this.db.withContext(toTenant(auth), async (tx) => {
      const claimed = await tx.$queryRaw<{ company_id: string; rows_accepted: CsvRowOk[] }[]>`
        UPDATE csv_import SET status = 'COMMITTED'
         WHERE id = ${importId}::uuid AND status = 'DRY_RUN' AND expires_at > now()
        RETURNING company_id, rows_accepted`;
      const c = claimed[0];
      if (!c) throw conflict('import_unavailable', 'This check has expired or was already applied');
      await assertCompanyOpen(tx, auth, c.company_id);
      const rows = c.rows_accepted;
      const inserted =
        rows.length === 0
          ? 0
          : await tx.$executeRaw`
        INSERT INTO vehicle (building_id, company_id, plate_norm, owner_name, vehicle_type, valid_until)
        SELECT ${buildingId}::uuid, ${c.company_id}::uuid, p, NULLIF(o, ''), t::vehicle_type, NULLIF(d, '')::date
          FROM unnest(${rows.map((r) => r.plate)}::text[], ${rows.map((r) => r.ownerName ?? '')}::text[],
                      ${rows.map((r) => r.vehicleType)}::text[], ${rows.map((r) => r.validUntil ?? '')}::text[]) AS x(p, o, t, d)
        ON CONFLICT (building_id, plate_norm) WHERE active DO NOTHING`;
      await appendAudit(tx, {
        actorKind: 'USER',
        actorId: auth.userId,
        buildingId,
        action: 'vehicle.csv_committed',
        subjectType: 'csv_import',
        subjectId: importId,
        detail: { inserted, skipped: rows.length - inserted },
      });
      return { inserted, skipped: rows.length - inserted };
    });
  }
}
