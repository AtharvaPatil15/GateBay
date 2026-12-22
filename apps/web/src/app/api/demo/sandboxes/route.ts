import { AppError } from '@gatebay/shared';
import { services } from '../../../../server/container';
import { clientIp, setSessionCookie } from '../../../../server/session';

export const dynamic = 'force-dynamic';

const reply = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Makes a private sandbox and signs the visitor in as the guard. Public, so it is guarded by the entry check and caps. */
export async function POST(req: Request): Promise<Response> {
  try {
    const { demo } = services();
    if (!demo.enabled) return reply({ error: { code: 'not_found' } }, 404);
    const origin = req.headers.get('origin');
    const host = req.headers.get('host');
    if (!origin || !host || new URL(origin).host !== host)
      return reply({ error: { code: 'forbidden' } }, 403);
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json'))
      return reply({ error: { code: 'invalid' } }, 415);
    const text = await req.text();
    if (text.length > 2000) return reply({ error: { code: 'too_large' } }, 413);
    const b = JSON.parse(text) as { challenge?: unknown; nonce?: unknown; invite?: unknown };
    const s = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const ip = await clientIp();
    const r = await demo.start({
      ...(s(b.challenge) ? { challenge: s(b.challenge)! } : {}),
      ...(s(b.nonce) ? { nonce: s(b.nonce)! } : {}),
      invite: s(b.invite),
      ip,
    });
    await setSessionCookie(r.token, r.expiresAt);
    return reply({ next: '/gate' });
  } catch (e) {
    if (e instanceof AppError) return reply({ error: { code: e.code } }, e.status);
    if (e instanceof SyntaxError) return reply({ error: { code: 'invalid' } }, 400);
    console.error(
      'demo error',
      e instanceof Error ? e.name + ' ' + e.message.slice(0, 200) : 'unknown',
    );
    return reply({ error: { code: 'internal' } }, 500);
  }
}
