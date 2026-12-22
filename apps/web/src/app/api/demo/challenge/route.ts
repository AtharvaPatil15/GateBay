import { services } from '../../../../server/container';

export const dynamic = 'force-dynamic';

/** A fresh entry check for the start page. Not found when demo mode is off. */
export async function GET(): Promise<Response> {
  const { demo } = services();
  if (!demo.enabled) return Response.json({ error: { code: 'not_found' } }, { status: 404 });
  return Response.json(demo.challenge(), { headers: { 'Cache-Control': 'no-store' } });
}
