'use client';
import Link from 'next/link';
import { startTransition, useActionState, useState } from 'react';
import { errorText } from '../../../server/messages';
import { importCheckAction, importCommitAction, type ImportState } from '../../actions';

const REASON: Record<string, string> = {
  already_registered: 'Already registered',
  plate_invalid_characters: 'Characters that are not A to Z or 0 to 9',
  plate_too_short: 'Too short',
  plate_too_long: 'Too long',
  plate_empty: 'Empty plate',
  duplicate_in_file: 'Appears twice in the file',
  owner_too_long: 'Owner name is longer than 80 characters',
  bad_date: 'Date is not YYYY-MM-DD',
  bad_vehicle_type: 'Type is not car, two wheeler or other',
};
export function ImportForm(props: {
  csrf: string;
  companies: { id: string; name: string }[] | null;
}) {
  const [checked, check, checking] = useActionState<ImportState, FormData>(importCheckAction, {});
  const [done, commit, committing] = useActionState<ImportState, FormData>(importCommitAction, {});
  const [tooLarge, setTooLarge] = useState(false);
  const err = tooLarge ? 'csv_too_large' : (checked.error ?? done.error);
  const c = checked.checked;

  return (
    <div className="page">
      {err ? (
        <p className="msg err" role="alert">
          {errorText(err)}
        </p>
      ) : null}
      {done.done ? (
        <p className="msg ok" role="status">
          Imported {done.done.inserted} vehicles. {done.done.skipped} skipped because the plate was
          already registered. <Link href="/vehicles">Back to vehicles</Link>
        </p>
      ) : (
        <>
          <section>
            <div className="sh">
              <h2>Step 1: check the file</h2>
              <span className="meta">Nothing is saved yet</span>
            </div>
            <p className="mut" style={{ marginBottom: 12 }}>
              One vehicle per line: <span className="mono">plate,owner,type,valid_until</span>. Type
              is car, two wheeler or other. The date is YYYY-MM-DD. Up to 2000 rows and 1 MB.
            </p>
            <form
              action={check}
              className="row"
              onSubmit={(e) => {
                // Sent by hand so the pasted rows and the chosen file stay in the form after a refusal. A file
                // over the limit is stopped here: the server would cut the upload off before it could say why.
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const file = data.get('file');
                const large = file instanceof File && file.size > 1_000_000;
                setTooLarge(large);
                if (!large) startTransition(() => check(data));
              }}
            >
              <input type="hidden" name="csrf" value={props.csrf} />
              {props.companies ? (
                <div className="field">
                  <label htmlFor="companyId">Company</label>
                  <select className="in" id="companyId" name="companyId" required defaultValue="">
                    <option value="" disabled>
                      Choose
                    </option>
                    {props.companies.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="field" style={{ flexBasis: '100%' }}>
                <label htmlFor="text">Paste the rows</label>
                <textarea className="in" id="text" name="text" rows={6} spellCheck={false} />
              </div>
              <div className="field">
                <label htmlFor="file">Or choose a file</label>
                <input className="in" id="file" name="file" type="file" accept=".csv,text/csv" />
              </div>
              <button className="btn wide" type="submit" disabled={checking}>
                {checking ? 'Checking' : 'Check the file'}
              </button>
            </form>
          </section>

          {c ? (
            <section aria-live="polite">
              <div className="sh">
                <h2>Step 2: confirm</h2>
                <span className="meta">
                  {c.accepted} ready, {c.rejectedCount} rejected
                </span>
              </div>
              {c.rejected.length > 0 ? (
                <table>
                  <colgroup>
                    <col style={{ width: 80 }} />
                    <col style={{ width: 160 }} />
                    <col />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Line</th>
                      <th>Plate</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.rejected.map((r, i) => (
                      <tr key={i}>
                        <td className="mono mut">{r.line}</td>
                        <td className="mono">
                          <span className="c">{r.plate ?? ''}</span>
                        </td>
                        <td>{REASON[r.reason] ?? r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              <form action={commit} style={{ marginTop: 12 }}>
                <input type="hidden" name="csrf" value={props.csrf} />
                <input type="hidden" name="importId" value={c.importId} />
                <button
                  className="btn primary wide"
                  type="submit"
                  disabled={committing || c.accepted === 0}
                >
                  {committing ? 'Importing' : `Import ${c.accepted} vehicles`}
                </button>
              </form>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
