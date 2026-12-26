import { AppError } from '@gatebay/shared';
import { services } from '../../../../../server/container';
import { currentAuth } from '../../../../../server/session';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const refuse = (status: number, text: string) => new Response(text, { status, headers: HEADERS });

/** The photo behind a gate event, decrypted here. For the manager of that building; the service audits every view. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await currentAuth();
  if (!auth) return refuse(401, 'Not allowed');
  try {
    const jpeg = await services().plates.image(auth, (await params).id);
    return new Response(new Uint8Array(jpeg), {
      headers: { ...HEADERS, 'Content-Type': 'image/jpeg', 'Content-Disposition': 'inline' },
    });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return refuse(e.status, e.status === 403 ? 'Not allowed' : 'No photo');
  }
}
