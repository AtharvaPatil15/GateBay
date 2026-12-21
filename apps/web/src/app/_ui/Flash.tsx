import { errorText, okText } from '../../server/session';

/** Shows the result of the last form: ?e=code for a failure, ?ok=text for a success. */
export function Flash({ e, ok }: { e?: string | undefined; ok?: string | undefined }) {
  const err = errorText(e);
  if (err)
    return (
      <p className="msg err" role="alert">
        {err}
      </p>
    );
  const done = okText(ok);
  if (done)
    return (
      <p className="msg ok" role="status">
        {done}
      </p>
    );
  return null;
}
