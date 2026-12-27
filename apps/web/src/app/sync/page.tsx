import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { resolveIssueAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateTimeText, q1, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sync issues' };

const KIND: Record<string, string> = {
  TOO_OLD: 'Older than 72 hours, not recorded',
  DUPLICATE_IN: 'Entry for a vehicle already inside',
  OUT_WITHOUT_IN: 'Exit with no entry',
  OFFLINE_OVERRIDE: 'Admitted offline against a rule',
  CLOCK_WRONG: 'Phone clock was ahead, recorded at the time it arrived',
};

/** Entries of a revoked phone are not in the gate log, so the list has to say what each one was. */
const FROM_REVOKED = {
  IN: 'Entry saved on a revoked device, not recorded',
  OUT: 'Exit saved on a revoked device, not recorded',
  none: 'Turned away on a revoked device, not recorded',
};

export default async function Sync({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const { timeZone } = await services().directory.me(auth);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const issues = await services().building.listSyncIssues(auth);
  return (
    <Shell
      auth={auth}
      current="sync"
      title="Sync issues"
      sub="Events from gate phones that need a manager to look at them"
    >
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Open sync issues">
          {issues.length === 0 ? (
            <p className="empty">No open issues.</p>
          ) : (
            <div className="tw">
              <table>
                <colgroup>
                  <col />
                  <col style={{ width: 144 }} />
                  <col style={{ width: 152 }} />
                  <col style={{ width: 152 }} />
                  <col style={{ width: 120 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th>Plate</th>
                    <th>Happened</th>
                    <th>Received</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <span className="st ask">
                          <span>
                            {i.kind === 'REVOKED_DEVICE'
                              ? FROM_REVOKED[i.direction ?? 'none']
                              : (KIND[i.kind] ?? i.kind)}
                          </span>
                        </span>
                      </td>
                      <td className="mono">{i.plate ? showPlate(i.plate) : ''}</td>
                      <td className="mono mut">
                        {i.occurredAt ? dateTimeText(i.occurredAt, timeZone) : ''}
                      </td>
                      <td className="mono mut">{dateTimeText(i.createdAt, timeZone)}</td>
                      <td>
                        <form action={resolveIssueAction}>
                          <input type="hidden" name="csrf" value={auth.csrf} />
                          <input type="hidden" name="id" value={i.id} />
                          <button className="btn" type="submit">
                            Resolve
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Shell>
  );
}
