import { services } from '../../server/container';
import { readNotice } from '../../server/flash';
import { requireAuth } from '../../server/session';
import { addGateAction, renameGateAction, saveSettingsAction } from '../actions';
import { Flash } from '../_ui/Flash';
import { Shell } from '../_ui/Shell';
import { q1 } from '../_ui/format';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Settings' };

export default async function Settings({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireAuth(['building_manager']);
  const q = await searchParams;
  const notice = await readNotice(q1(q.m));
  const typed = notice?.form === 'rules' ? notice.values : undefined;
  const { building } = services();
  const [s, gates] = await Promise.all([building.getSettings(auth), building.listGates(auth)]);
  const gateTyped = notice?.form === 'gate' ? notice.values : undefined;
  const kept = <T,>(name: string, saved: T): T | string => typed?.[name] ?? saved;
  const num = (
    id: string,
    label: string,
    name: string,
    value: number,
    min: number,
    max: number,
    hint?: string,
  ) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="in mono"
        name={name}
        type="number"
        min={min}
        max={max}
        defaultValue={kept(name, value)}
        required
      />
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
  return (
    <Shell auth={auth} current="settings" title="Settings" sub="Rules for this building">
      <Flash notice={notice} />
      <div className="page">
        <section aria-label="Building rules">
          <form action={saveSettingsAction} key={typed ? notice!.nonce : 'saved'}>
            <input type="hidden" name="csrf" value={auth.csrf} />
            <div className="row cols">
              {num(
                's-bays',
                'Total bays',
                'totalBays',
                s.totalBays,
                0,
                100000,
                '0 means not set, and the building total is not checked',
              )}
              <div className="field">
                <label htmlFor="s-quota">When a limit is reached</label>
                <select
                  id="s-quota"
                  className="in"
                  name="quotaMode"
                  defaultValue={kept('quotaMode', s.quotaMode)}
                >
                  <option value="WARN">Let the vehicle in and flag it</option>
                  <option value="BLOCK">Ask the guard to stop it</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="s-unknown">Unknown vehicles</label>
                <select
                  id="s-unknown"
                  className="in"
                  name="unknownPolicy"
                  defaultValue={kept('unknownPolicy', s.unknownPolicy)}
                >
                  <option value="REQUIRE_APPROVAL">Need approval from the company</option>
                  <option value="ADMIT_AND_FLAG">Let in and flag</option>
                </select>
              </div>
            </div>
            <div className="row cols">
              {num(
                's-esc',
                'Escalate after (minutes)',
                'escalationMinutes',
                s.escalationMinutes,
                1,
                30,
                'If the company has not answered by then, you are asked too',
              )}
              {num(
                's-sms',
                'Send SMS after (minutes)',
                'smsAfterMinutes',
                s.smsAfterMinutes,
                0,
                30,
                'After the inbox message and email. 0 means at the same time',
              )}
              {num(
                's-hard',
                'Expire request after (minutes)',
                'hardTimeoutMinutes',
                s.hardTimeoutMinutes,
                5,
                120,
                'Longer than the escalation time',
              )}
              {num(
                's-auto',
                'Close open entries after (hours)',
                'autoCloseHours',
                s.autoCloseHours,
                6,
                48,
                'A vehicle still inside after this is recorded as out',
              )}
            </div>
            <div className="row cols">
              {num(
                's-window',
                'Approval stays valid for (minutes)',
                'approvalWindowMinutes',
                s.approvalWindowMinutes,
                15,
                1440,
                'How long a visitor can still be let in after a company says yes',
              )}
              {num(
                's-pass-hours',
                'New passes last (hours)',
                'passDefaultHours',
                s.passDefaultHours,
                1,
                168,
                'What a new visitor pass starts with. It can be changed on each pass',
              )}
              {num(
                's-pass-entries',
                'Entries on a new pass',
                'passDefaultEntries',
                s.passDefaultEntries,
                1,
                50,
                'How many times the visitor can come in. It can be changed on each pass',
              )}
            </div>
            <div className="row cols">
              {num(
                's-photos',
                'Keep plate photos for (days)',
                'photoRetentionDays',
                s.photoRetentionDays,
                1,
                90,
                'Then the photo is deleted. Counts for photos taken after you save',
              )}
              {num(
                's-events',
                'Keep the gate log for (months)',
                'eventRetentionMonths',
                s.eventRetentionMonths,
                1,
                36,
                'Older entries, requests and resolved sync issues are deleted every day and cannot be brought back',
              )}
            </div>
            <button className="btn primary" type="submit">
              Save settings
            </button>
          </form>
        </section>

        <section aria-label="Gates">
          <div className="sh">
            <h2>Gates</h2>
            <span className="meta">{gates.length} in this building</span>
          </div>
          <div className="tw">
            <table>
              <colgroup>
                <col />
                <col style={{ width: 120 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {gates.map((g) => (
                  <tr key={g.id}>
                    <td colSpan={2} style={{ padding: 0 }}>
                      <form
                        action={renameGateAction}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 120px',
                          alignItems: 'center',
                        }}
                      >
                        <input type="hidden" name="csrf" value={auth.csrf} />
                        <input type="hidden" name="id" value={g.id} />
                        <input
                          className="in"
                          style={{ maxWidth: 320 }}
                          name="name"
                          defaultValue={g.name}
                          maxLength={60}
                          aria-label={`Name of ${g.name}`}
                        />
                        <button className="btn" type="submit">
                          Rename
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="add" open={gateTyped !== undefined}>
            <summary>Add a gate</summary>
            <form className="body" action={addGateAction}>
              <input type="hidden" name="csrf" value={auth.csrf} />
              <div className="row">
                <div className="field">
                  <label htmlFor="g-name">Name</label>
                  <input
                    id="g-name"
                    className="in"
                    name="name"
                    required
                    maxLength={60}
                    defaultValue={gateTyped?.name}
                  />
                </div>
                <button className="btn primary" type="submit">
                  Add gate
                </button>
              </div>
            </form>
          </details>
        </section>
      </div>
    </Shell>
  );
}
