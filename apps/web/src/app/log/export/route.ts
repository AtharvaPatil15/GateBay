import { NextResponse } from 'next/server';
import { parseLogFilter } from '../../../server/building';
import { services } from '../../../server/container';
import { currentAuth } from '../../../server/session';

export const dynamic = 'force-dynamic';

/** The gate log as a CSV download. Needs a signed-in manager or company admin; the service audits the export. */
export async function GET(req: Request): Promise<Response> {
  const auth = await currentAuth();
  if (!auth || (auth.role !== 'building_manager' && auth.role !== 'company_admin'))
    return new NextResponse('Not allowed', { status: 403 });
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const { csv, truncated } = await services().building.exportLog(auth, parseLogFilter(q));
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="gate-log.csv"',
      'Cache-Control': 'no-store',
      ...(truncated ? { 'X-Export-Truncated': 'true' } : {}),
    },
  });
}
