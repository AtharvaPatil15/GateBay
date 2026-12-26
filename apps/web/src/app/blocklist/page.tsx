import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { addBlockAction, removeBlockAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { dateText, q1, showPlate } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Blocklist' };

export default async function Blocklist({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'block' ? notice.values : undefined;
  const list = await services().building.listBlocklist(auth);
  const { timeZone } = await services().directory.me(auth);
  return (
    <Shell
      auth={auth}
      current="blocklist"
      title="Blocklist"
      sub="A plate on this list is refused at the gate, even with an approval or a pass"
    >
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Add a plate">
          <details className="add" open={typed !== undefined}>
            <summary>Add a plate</summary>
            <form className="body" action={addBlockAction} key={typed ? notice!.nonce : 'blank'}>
              <input type="hidden" name="csrf" value={auth.csrf} />
              <div className="row">
                <div className="field">
                  <label htmlFor="b-plate">Plate</label>
                  <input
                    id="b-plate"
                    className="in mono"
                    name="plate"
                    defaultValue={typed?.plate}
                    required
                    maxLength={20}
                    autoComplete="off"
                  />
                </div>
                <div className="field">
                  <label htmlFor="b-reason">Reason (optional)</label>
                  <input
                    id="b-reason"
                    className="in"
                    name="reason"
                    defaultValue={typed?.reason}
                    maxLength={200}
                    autoComplete="off"
                  />
                </div>
                <button className="btn primary" type="submit">
                  Block
                </button>
              </div>
            </form>
          </details>
        </section>

        <section aria-label="Blocked plates">
          {list.length === 0 ? (
            <p className="empty">No plates are blocked.</p>
          ) : (
            <div className="tw">
              <table>
                <colgroup>
                  <col style={{ width: 160 }} />
                  <col />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 120 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Plate</th>
                    <th>Reason</th>
                    <th>Added</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((e) => (
                    <tr key={e.id}>
                      <td className="mono">
                        <span className="c">{showPlate(e.plate)}</span>
                      </td>
                      <td className="mut">
                        <span className="c">{e.reason ?? ''}</span>
                      </td>
                      <td className="mono mut">{dateText(e.createdAt, timeZone)}</td>
                      <td>
                        {/* Two steps without script: open, then confirm. */}
                        <details>
                          <summary className="btn">Remove</summary>
                          <form action={removeBlockAction}>
                            <input type="hidden" name="csrf" value={auth.csrf} />
                            <input type="hidden" name="id" value={e.id} />
                            <button
                              className="btn danger"
                              type="submit"
                              aria-label={`Confirm removing ${showPlate(e.plate)}`}
                            >
                              Confirm
                            </button>
                          </form>
                        </details>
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
