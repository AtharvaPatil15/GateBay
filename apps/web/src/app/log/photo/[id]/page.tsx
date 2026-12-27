import { AppError } from '@gatebay/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { services } from '../../../../server/container';
import { requireAuth } from '../../../../server/session';
import { Shell } from '../../../_ui/Shell';
import { dateTimeText, showPlate } from '../../../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Gate photo' };

export default async function GatePhoto({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(['building_manager']);
  const { directory, plates } = services();
  const [{ timeZone }, p] = await Promise.all([
    directory.me(auth),
    plates.photo(auth, (await params).id).catch((e: unknown) => {
      if (e instanceof AppError && e.status === 404) notFound();
      throw e;
    }),
  ]);
  return (
    <Shell
      auth={auth}
      current="log"
      title="Gate photo"
      sub={`${showPlate(p.plate)} at ${p.gate}, ${dateTimeText(p.at, timeZone)}`}
    >
      <div className="page">
        <section aria-label="Photo">
          {p.state === 'ok' ? (
            // Not preloaded or fetched ahead: each time the picture is sent, the view is written to the audit log.
            <img
              className="gphoto"
              src={`/log/photo/${p.eventId}/image`}
              alt={`Photo taken at the gate for ${showPlate(p.plate)}`}
              loading="lazy"
            />
          ) : (
            <p className="empty">
              {p.state === 'deleted'
                ? 'This photo has been deleted. Photos are kept for a limited time only.'
                : 'This photo can no longer be opened.'}
            </p>
          )}
        </section>
        <section aria-label="Details">
          <dl className="kv">
            <dt>Reader saw</dt>
            <dd>
              {p.textRead ? (
                <>
                  <span className="mono">{showPlate(p.textRead)}</span>
                  {p.confidence === null ? '' : ` (${Math.round(p.confidence * 100)}% sure)`}
                </>
              ) : (
                'Nothing was read'
              )}
            </dd>
            <dt>Guard confirmed</dt>
            <dd className="mono">{showPlate(p.textConfirmed ?? p.plate)}</dd>
            {p.state !== 'deleted' && p.deleteAfter ? (
              <>
                <dt>Will be deleted</dt>
                <dd>
                  {auth.sandbox ? 'When this demo ends' : dateTimeText(p.deleteAfter, timeZone)}
                </dd>
              </>
            ) : null}
          </dl>
        </section>
        <div>
          <Link className="btn" href="/log">
            Back to the gate log
          </Link>
        </div>
      </div>
    </Shell>
  );
}
